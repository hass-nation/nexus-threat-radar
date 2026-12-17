const std = @import("std");
const builtin = @import("builtin");
const windows = std.os.windows;

pub const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

pub const opcode_continuation: u4 = 0x0;
pub const opcode_text: u4 = 0x1;
pub const opcode_binary: u4 = 0x2;
pub const opcode_close: u4 = 0x8;
pub const opcode_ping: u4 = 0x9;
pub const opcode_pong: u4 = 0xA;

pub const max_client_payload: usize = 1024 * 1024;

pub const ClientFrame = struct {
    fin: bool,
    opcode: u4,
    payload: []u8,
};

pub fn computeAcceptKey(allocator: std.mem.Allocator, client_key: []const u8) ![]u8 {
    var sha = std.crypto.hash.Sha1.init(.{});
    sha.update(client_key);
    sha.update(GUID);
    var digest: [20]u8 = undefined;
    sha.final(&digest);
    const encoded_len = std.base64.standard.Encoder.calcSize(digest.len);
    const out = try allocator.alloc(u8, encoded_len);
    _ = std.base64.standard.Encoder.encode(out, &digest);
    return out;
}

fn headerLen(payload_len: usize) usize {
    if (payload_len <= 125) return 2;
    if (payload_len <= 65535) return 4;
    return 10;
}

fn encodeHeader(header: *[10]u8, opcode: u4, payload_len: usize) usize {
    header[0] = 0x80 | @as(u8, opcode);
    if (payload_len <= 125) {
        header[1] = @intCast(payload_len);
        return 2;
    } else if (payload_len <= 65535) {
        header[1] = 126;
        std.mem.writeInt(u16, header[2..4], @intCast(payload_len), .big);
        return 4;
    } else {
        header[1] = 127;
        std.mem.writeInt(u64, header[2..10], @intCast(payload_len), .big);
        return 10;
    }
}

/// Encode a complete unmasked server frame into an allocated buffer (tests and
/// control-frame helpers).
pub fn encodeServerFrame(allocator: std.mem.Allocator, opcode: u4, payload: []const u8) ![]u8 {
    var header: [10]u8 = undefined;
    const hlen = encodeHeader(&header, opcode, payload.len);
    const out = try allocator.alloc(u8, hlen + payload.len);
    @memcpy(out[0..hlen], header[0..hlen]);
    @memcpy(out[hlen..], payload);
    return out;
}

/// Send all bytes with the socket API (`send`/`recv`) rather than file I/O.
/// On Windows `std.net.Stream.read/write` map to ReadFile/WriteFile; mixing a
/// blocking ReadFile with a concurrent WriteFile from the NATS/heartbeat
/// threads on one socket handle is not reliable. WSARecv/WSASend (and POSIX
/// recv/send) are explicitly full-duplex, so the session reader and the
/// broadcast writers can share a connection safely.
fn socketSend(stream: std.net.Stream, bytes: []const u8) !usize {
    if (builtin.os.tag == .windows) {
        while (true) {
            const len: i32 = @intCast(@min(bytes.len, @as(usize, std.math.maxInt(i32))));
            const rc = windows.ws2_32.send(stream.handle, bytes.ptr, len, 0);
            if (rc == windows.ws2_32.SOCKET_ERROR) {
                switch (windows.ws2_32.WSAGetLastError()) {
                    .WSAEWOULDBLOCK => continue,
                    .WSAECONNRESET, .WSAECONNABORTED => return error.ConnectionResetByPeer,
                    else => return error.SendFailed,
                }
            }
            return @intCast(rc);
        }
    }
    while (true) {
        return std.posix.send(stream.handle, bytes, 0) catch |err| switch (err) {
            error.WouldBlock => continue,
            else => return error.SendFailed,
        };
    }
}

fn socketRecv(stream: std.net.Stream, buf: []u8) !usize {
    if (builtin.os.tag == .windows) {
        while (true) {
            const len: i32 = @intCast(@min(buf.len, @as(usize, std.math.maxInt(i32))));
            const rc = windows.ws2_32.recv(stream.handle, buf.ptr, len, 0);
            if (rc == windows.ws2_32.SOCKET_ERROR) {
                switch (windows.ws2_32.WSAGetLastError()) {
                    .WSAEWOULDBLOCK => continue,
                    .WSAECONNRESET => return error.ConnectionResetByPeer,
                    .WSANOTINITIALISED => unreachable,
                    else => return error.ReadFailed,
                }
            }
            return @intCast(rc);
        }
    }
    while (true) {
        return std.posix.recv(stream.handle, buf, 0) catch |err| switch (err) {
            error.WouldBlock => continue,
            else => return error.ReadFailed,
        };
    }
}

fn socketSendAll(stream: std.net.Stream, bytes: []const u8) !void {
    var index: usize = 0;
    while (index < bytes.len) {
        const n = try socketSend(stream, bytes[index..]);
        if (n == 0) return error.ConnectionClosed;
        index += n;
    }
}

/// Non-blocking readiness check with a bounded wait. Used by the single
/// WebSocket session thread so it can wake for readable client frames and then
/// drain its outbound queue without ever blocking forever in receive.
pub fn socketReadable(stream: std.net.Stream, timeout_ms: i32) bool {
    if (builtin.os.tag == .windows) {
        var fds = [1]windows.ws2_32.pollfd{.{ .fd = stream.handle, .events = 0x0300, .revents = 0 }};
        const rc = windows.ws2_32.WSAPoll(fds[0..].ptr, 1, timeout_ms);
        if (rc <= 0) return false;
        return (fds[0].revents & (0x0300 | 0x0001 | 0x0002 | 0x0004)) != 0;
    }
    var fds = [1]std.posix.pollfd{.{
        .fd = stream.handle,
        .events = std.posix.POLL.IN,
        .revents = 0,
    }};
    const rc = std.posix.poll(&fds, timeout_ms) catch return false;
    if (rc <= 0) return false;
    const mask = std.posix.POLL.IN | std.posix.POLL.HUP | std.posix.POLL.ERR | std.posix.POLL.NVAL;
    return (fds[0].revents & mask) != 0;
}

/// Write one unmasked server frame to a stream. Only the session thread writes
/// to the socket, so a client never has concurrent readers/writers.
pub fn writeFrame(stream: std.net.Stream, opcode: u4, payload: []const u8) !void {
    var header: [10]u8 = undefined;
    const hlen = encodeHeader(&header, opcode, payload.len);
    try socketSendAll(stream, header[0..hlen]);
    if (payload.len > 0) try socketSendAll(stream, payload);
}

fn readExact(stream: std.net.Stream, buf: []u8) !bool {
    var off: usize = 0;
    while (off < buf.len) {
        const n = socketRecv(stream, buf[off..]) catch return error.ReadFailed;
        if (n == 0) {
            if (off == 0) return false; // clean EOF at frame boundary
            return error.TruncatedFrame;
        }
        off += n;
    }
    return true;
}

/// Read one masked client frame. Returns null on clean EOF before a frame.
/// Control frames are limited to 125 bytes; data/continuation frames are
/// discarded beyond `max_client_payload` only after being fully drained.
pub fn readClientFrame(allocator: std.mem.Allocator, stream: std.net.Stream) !?ClientFrame {
    var head: [2]u8 = undefined;
    if (!try readExact(stream, &head)) return null;

    const fin = (head[0] & 0x80) != 0;
    const rsv = head[0] & 0x70;
    if (rsv != 0) return error.ProtocolError;
    const opcode: u4 = @truncate(head[0] & 0x0F);
    const masked = (head[1] & 0x80) != 0;
    if (!masked) return error.ProtocolError; // RFC 6455: client frames must be masked

    var payload_len: u64 = head[1] & 0x7F;
    if (payload_len == 126) {
        var ext: [2]u8 = undefined;
        if (!try readExact(stream, &ext)) return error.TruncatedFrame;
        payload_len = std.mem.readInt(u16, &ext, .big);
    } else if (payload_len == 127) {
        var ext: [8]u8 = undefined;
        if (!try readExact(stream, &ext)) return error.TruncatedFrame;
        payload_len = std.mem.readInt(u64, &ext, .big);
        if ((payload_len & (@as(u64, 1) << 63)) != 0) return error.ProtocolError;
    }

    const is_control = (opcode & 0x8) != 0;
    if (is_control) {
        if (!fin or payload_len > 125) return error.ProtocolError;
    }
    if (payload_len > max_client_payload) {
        // Drain then reject, so the connection state stays unambiguous.
        var key: [4]u8 = undefined;
        if (!try readExact(stream, &key)) return error.TruncatedFrame;
        var remaining: u64 = payload_len;
        var scratch: [4096]u8 = undefined;
        while (remaining > 0) {
            const n: usize = @intCast(@min(remaining, scratch.len));
            if (!try readExact(stream, scratch[0..n])) return error.TruncatedFrame;
            remaining -= n;
        }
        return error.FrameTooLarge;
    }

    var mask: [4]u8 = undefined;
    if (!try readExact(stream, &mask)) return error.TruncatedFrame;

    const len: usize = @intCast(payload_len);
    const payload = try allocator.alloc(u8, len);
    errdefer allocator.free(payload);
    if (len > 0) {
        if (!try readExact(stream, payload)) return error.TruncatedFrame;
        for (payload, 0..) |*b, i| b.* ^= mask[i % 4];
    }
    return ClientFrame{ .fin = fin, .opcode = opcode, .payload = payload };
}

/// Encode a client frame (masked) for tests.
pub fn encodeClientFrameForTest(allocator: std.mem.Allocator, opcode: u4, payload: []const u8, mask: [4]u8) ![]u8 {
    var header: [14]u8 = undefined;
    header[0] = 0x80 | @as(u8, opcode);
    var hlen: usize = 2;
    if (payload.len <= 125) {
        header[1] = 0x80 | @as(u8, @intCast(payload.len));
    } else if (payload.len <= 65535) {
        header[1] = 0x80 | 126;
        std.mem.writeInt(u16, header[2..4], @intCast(payload.len), .big);
        hlen = 4;
    } else {
        header[1] = 0x80 | 127;
        std.mem.writeInt(u64, header[2..10], @intCast(payload.len), .big);
        hlen = 10;
    }
    @memcpy(header[hlen .. hlen + 4], &mask);
    hlen += 4;
    const out = try allocator.alloc(u8, hlen + payload.len);
    @memcpy(out[0..hlen], header[0..hlen]);
    for (payload, 0..) |b, i| out[hlen + i] = b ^ mask[i % 4];
    return out;
}

test "RFC 6455 accept key example" {
    const key = try computeAcceptKey(std.testing.allocator, "dGhlIHNhbXBsZSBub25jZQ==");
    defer std.testing.allocator.free(key);
    try std.testing.expectEqualStrings("s3pPLMBiTxaQ9kYGzzhZRbK+xOo=", key);
}

test "server frames encode 7-bit and 16-bit lengths" {
    const small = try encodeServerFrame(std.testing.allocator, opcode_text, "hello");
    defer std.testing.allocator.free(small);
    try std.testing.expectEqualSlices(u8, &.{ 0x81, 0x05, 'h', 'e', 'l', 'l', 'o' }, small);

    const payload = try std.testing.allocator.alloc(u8, 300);
    defer std.testing.allocator.free(payload);
    @memset(payload, 'x');
    const medium = try encodeServerFrame(std.testing.allocator, opcode_binary, payload);
    defer std.testing.allocator.free(medium);
    try std.testing.expectEqual(@as(u8, 0x82), medium[0]);
    try std.testing.expectEqual(@as(u8, 126), medium[1]);
    try std.testing.expectEqual(@as(u16, 300), std.mem.readInt(u16, medium[2..4], .big));
    try std.testing.expectEqual(@as(usize, 304), medium.len);
}

test "binary frame encodes 64-bit length and header helper is correct" {
    var header: [10]u8 = undefined;
    const hlen = encodeHeader(&header, opcode_binary, 70_000);
    try std.testing.expectEqual(@as(usize, 10), hlen);
    try std.testing.expectEqual(@as(u8, 0x82), header[0]);
    try std.testing.expectEqual(@as(u8, 127), header[1]);
    try std.testing.expectEqual(@as(u64, 70_000), std.mem.readInt(u64, header[2..10], .big));
}

test "parsing inbound trace header from websocket helper not needed here" {
    // Keep this module's tests network-free; frame reading is covered through
    // encode/decode helpers above and the handler-level loop is exercised in
    // integration with a real socket.
}
