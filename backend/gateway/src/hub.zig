const std = @import("std");
const ws = @import("ws.zig");
const cache_mod = @import("cache.zig");

pub const MAX_FORWARD_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_QUEUED_FRAMES: usize = 64;
pub const MAX_QUEUED_BYTES: usize = 8 * 1024 * 1024;

pub const NatsMessage = struct {
    subject: []const u8,
    sid: []const u8,
    reply: ?[]const u8,
    size: usize,
    header_size: usize,
};

pub const NatsFrame = union(enum) {
    msg: NatsMessage,
    ping,
    pong,
    info,
    ok,
    err: []const u8,
    ignore,
};

pub const NatsEndpoint = struct {
    host: []const u8,
    port: u16,
};

pub const OutboundFrame = struct {
    opcode: u4,
    payload: []u8,
};

/// Per-connection state shared between the NATS bridge (which only enqueues)
/// and the WebSocket session thread (the only reader and writer of the socket).
/// Avoiding cross-thread socket writes keeps the Windows gateway reliable and
/// gives slow clients a bounded queue: frames are dropped and counted rather
/// than blocking the NATS reader.
pub const WsClient = struct {
    hub: *Hub,
    id: u64,
    mutex: std.Thread.Mutex = .{},
    queue: std.ArrayList(OutboundFrame),
    queued_bytes: usize = 0,
    closed: bool = false,

    /// Drain the bounded queue into a caller-owned batch. Payload ownership
    /// moves to the batch; release it with `Hub.freeFrames`.
    pub fn takePending(self: *WsClient) !?[]OutboundFrame {
        self.mutex.lock();
        defer self.mutex.unlock();
        if (self.closed or self.queue.items.len == 0) return null;
        const frames = try self.hub.allocator.dupe(OutboundFrame, self.queue.items);
        self.queue.clearRetainingCapacity();
        self.queued_bytes = 0;
        return frames;
    }
};

pub const Hub = struct {
    allocator: std.mem.Allocator,
    cache: *cache_mod.OverviewCache,
    nats_url: []const u8,
    nats_enabled: bool,
    mutex: std.Thread.Mutex = .{},
    clients: std.ArrayList(*WsClient),
    next_id: u64 = 1,
    upstream_connected: std.atomic.Value(bool) = std.atomic.Value(bool).init(false),
    dropped_frames: std.atomic.Value(u64) = std.atomic.Value(u64).init(0),

    pub fn init(allocator: std.mem.Allocator, cache: *cache_mod.OverviewCache, nats_url: []const u8, nats_enabled: bool) Hub {
        return .{
            .allocator = allocator,
            .cache = cache,
            .nats_url = nats_url,
            .nats_enabled = nats_enabled,
            .clients = std.ArrayList(*WsClient).init(allocator),
        };
    }

    pub fn deinit(self: *Hub) void {
        self.clients.deinit();
    }

    pub fn start(self: *Hub) !void {
        if (!self.nats_enabled) return;
        const thread = try std.Thread.spawn(.{}, natsLoop, .{self});
        thread.detach();
    }

    pub fn isUpstreamConnected(self: *const Hub) bool {
        return self.upstream_connected.load(.acquire);
    }

    pub fn upstreamStateText(self: *const Hub) []const u8 {
        return if (self.isUpstreamConnected())
            "{\"type\":\"upstream\",\"state\":\"connected\"}"
        else
            "{\"type\":\"upstream\",\"state\":\"disconnected\"}";
    }

    /// Register a WebSocket connection after the 101 response has been written.
    /// The caller's session thread owns the socket and must call `removeClient`.
    pub fn registerClient(self: *Hub) !*WsClient {
        const client = try self.allocator.create(WsClient);
        errdefer self.allocator.destroy(client);
        client.* = .{
            .hub = self,
            .id = 0,
            .queue = std.ArrayList(OutboundFrame).init(self.allocator),
        };

        self.mutex.lock();
        errdefer self.mutex.unlock();
        client.id = self.next_id;
        self.next_id += 1;
        try self.clients.append(client);
        self.mutex.unlock();
        return client;
    }

    /// Remove and free a client. Must be called only by its session thread after
    /// it has stopped using the client pointer. The socket itself is owned and
    /// closed by the connection thread, not by the hub.
    pub fn removeClient(self: *Hub, client: *WsClient) void {
        self.mutex.lock();
        for (self.clients.items, 0..) |c, i| {
            if (c == client) {
                _ = self.clients.swapRemove(i);
                break;
            }
        }
        self.mutex.unlock();

        client.mutex.lock();
        client.closed = true;
        for (client.queue.items) |frame| {
            if (frame.payload.len > 0) self.allocator.free(frame.payload);
        }
        client.queue.deinit();
        client.queued_bytes = 0;
        client.mutex.unlock();

        self.allocator.destroy(client);
    }

    /// Release a batch returned by `WsClient.takePending`.
    pub fn freeFrames(self: *Hub, frames: []OutboundFrame) void {
        for (frames) |frame| {
            if (frame.payload.len > 0) self.allocator.free(frame.payload);
        }
        if (frames.len > 0) self.allocator.free(frames);
    }

    /// Caller must hold `self.mutex`. Enqueue a copy for a single client.
    fn enqueueLocked(self: *Hub, client: *WsClient, opcode: u4, payload: []const u8) void {
        client.mutex.lock();
        defer client.mutex.unlock();
        if (client.closed) return;
        if (client.queue.items.len >= MAX_QUEUED_FRAMES or
            client.queued_bytes + payload.len > MAX_QUEUED_BYTES)
        {
            _ = self.dropped_frames.fetchAdd(1, .monotonic);
            return;
        }
        const copy = self.allocator.dupe(u8, payload) catch {
            _ = self.dropped_frames.fetchAdd(1, .monotonic);
            return;
        };
        client.queue.append(.{ .opcode = opcode, .payload = copy }) catch {
            if (copy.len > 0) self.allocator.free(copy);
            _ = self.dropped_frames.fetchAdd(1, .monotonic);
            return;
        };
        client.queued_bytes += payload.len;
    }

    /// Enqueue a frame for every connected client. Never blocks on socket I/O.
    fn broadcast(self: *Hub, opcode: u4, payload: []const u8) void {
        if (payload.len > MAX_FORWARD_BYTES) return;
        self.mutex.lock();
        defer self.mutex.unlock();
        for (self.clients.items) |client| {
            self.enqueueLocked(client, opcode, payload);
        }
    }

    fn broadcastBinary(self: *Hub, payload: []const u8) void {
        self.broadcast(ws.opcode_binary, payload);
    }

    fn broadcastText(self: *Hub, text: []const u8) void {
        self.broadcast(ws.opcode_text, text);
    }

    fn setConnected(self: *Hub, connected: bool) void {
        const previous = self.upstream_connected.swap(connected, .acq_rel);
        if (previous != connected) {
            self.broadcastText(if (connected)
                "{\"type\":\"upstream\",\"state\":\"connected\"}"
            else
                "{\"type\":\"upstream\",\"state\":\"disconnected\"}");
        }
    }
};

pub fn parseNatsUrl(url: []const u8) ?NatsEndpoint {
    var s = std.mem.trim(u8, url, " \t\r\n");
    if (s.len == 0) return null;
    if (std.mem.startsWith(u8, s, "nats://")) {
        s = s["nats://".len..];
    } else if (std.mem.indexOf(u8, s, "://") != null) {
        return null; // only plain nats:// is supported
    }
    if (std.mem.indexOfScalar(u8, s, '/')) |slash| s = s[0..slash];
    if (s.len == 0) return null;

    var host = s;
    var port: u16 = 4222;
    if (std.mem.lastIndexOfScalar(u8, s, ':')) |colon| {
        if (std.mem.indexOfScalar(u8, s, ']') == null or colon > (std.mem.indexOfScalar(u8, s, ']') orelse 0)) {
            host = s[0..colon];
            port = std.fmt.parseInt(u16, s[colon + 1 ..], 10) catch return null;
        }
    }
    if (host.len == 0) return null;
    if (port == 0) return null;
    return .{ .host = host, .port = port };
}

pub fn parseNatsLine(raw_line: []const u8) !NatsFrame {
    const line = std.mem.trim(u8, raw_line, " \t\r\n");
    if (line.len == 0) return .ignore;

    var toks: [8][]const u8 = undefined;
    var count: usize = 0;
    var it = std.mem.tokenizeScalar(u8, line, ' ');
    while (it.next()) |tok| {
        if (count >= toks.len) break;
        toks[count] = tok;
        count += 1;
    }
    if (count == 0) return .ignore;

    if (std.mem.eql(u8, toks[0], "MSG")) {
        if (count != 4 and count != 5) return error.BadNatsLine;
        const size = std.fmt.parseInt(usize, toks[count - 1], 10) catch return error.BadNatsLine;
        return .{ .msg = .{
            .subject = toks[1],
            .sid = toks[2],
            .reply = if (count == 5) toks[3] else null,
            .size = size,
            .header_size = 0,
        } };
    }
    if (std.mem.eql(u8, toks[0], "HMSG")) {
        if (count != 5 and count != 6) return error.BadNatsLine;
        const header_size = std.fmt.parseInt(usize, toks[count - 2], 10) catch return error.BadNatsLine;
        const size = std.fmt.parseInt(usize, toks[count - 1], 10) catch return error.BadNatsLine;
        if (header_size > size) return error.BadNatsLine;
        return .{ .msg = .{
            .subject = toks[1],
            .sid = toks[2],
            .reply = if (count == 6) toks[3] else null,
            .size = size,
            .header_size = header_size,
        } };
    }
    if (std.mem.eql(u8, toks[0], "PING")) return .ping;
    if (std.mem.eql(u8, toks[0], "PONG")) return .pong;
    if (std.mem.eql(u8, toks[0], "INFO")) return .info;
    if (std.mem.eql(u8, toks[0], "+OK")) return .ok;
    if (std.mem.startsWith(u8, line, "-ERR")) return .{ .err = line[4..] };
    return .ignore;
}

fn natsLoop(hub: *Hub) void {
    var backoff_ms: u64 = 500;
    while (true) {
        const had_connection = natsSession(hub) catch |err| blk: {
            std.log.warn("nats bridge session ended: {s}", .{@errorName(err)});
            break :blk false;
        };
        hub.setConnected(false);
        if (had_connection) backoff_ms = 500;
        std.Thread.sleep(backoff_ms * std.time.ns_per_ms);
        backoff_ms = @min(backoff_ms * 2, 10_000);
    }
}

fn natsSession(hub: *Hub) !bool {
    const endpoint = parseNatsUrl(hub.nats_url) orelse return error.InvalidNatsUrl;
    const allocator = std.heap.page_allocator;
    const stream = std.net.tcpConnectToHost(allocator, endpoint.host, endpoint.port) catch |err| {
        std.log.warn("nats connect {s}:{d} failed: {s}", .{ endpoint.host, endpoint.port, @errorName(err) });
        return false;
    };
    defer stream.close();

    var buffered = std.io.bufferedReader(stream.reader());
    const reader = buffered.reader();

    const info_line = (try reader.readUntilDelimiterOrEofAlloc(allocator, '\n', 64 * 1024)) orelse return false;
    defer allocator.free(info_line);
    if (!std.mem.startsWith(u8, info_line, "INFO ")) {
        std.log.warn("nats bridge expected INFO line", .{});
        return false;
    }

    const setup =
        "CONNECT {\"verbose\":false,\"pedantic\":false,\"tls_required\":false," ++
        "\"name\":\"nexus-gateway\",\"lang\":\"zig\",\"version\":\"0.1.0\",\"protocol\":1}\r\n" ++
        "SUB nexus.telemetry.v1.> 1\r\nPING\r\n";
    try stream.writeAll(setup);

    // Wait for the server's PONG to our PING before reporting connected. NATS
    // processes CONNECT/SUB/PING in order on a connection, so a PONG proves the
    // wildcard subscription is active and no telemetry frame can be missed by a
    // client that reacts to the "upstream connected" control frame.
    try awaitSubscriptionAck(reader, stream, allocator);

    hub.setConnected(true);
    std.log.info("nats bridge connected to {s}:{d}", .{ endpoint.host, endpoint.port });

    natsReadLoop(hub, reader, stream) catch |err| {
        std.log.warn("nats bridge read loop ended: {s}", .{@errorName(err)});
    };
    return true;
}

fn awaitSubscriptionAck(reader: anytype, stream: std.net.Stream, allocator: std.mem.Allocator) !void {
    while (true) {
        const line_owned = (try reader.readUntilDelimiterOrEofAlloc(allocator, '\n', 64 * 1024)) orelse
            return error.NatsClosed;
        defer allocator.free(line_owned);
        const frame = parseNatsLine(line_owned) catch continue;
        switch (frame) {
            .pong => return,
            .ping => try stream.writeAll("PONG\r\n"),
            .err => return error.NatsServerError,
            else => {},
        }
    }
}

fn discardExact(reader: anytype, count: usize) !void {
    var remaining = count;
    var scratch: [4096]u8 = undefined;
    while (remaining > 0) {
        const n = @min(remaining, scratch.len);
        try reader.readNoEof(scratch[0..n]);
        remaining -= n;
    }
}

fn natsReadLoop(hub: *Hub, reader: anytype, stream: std.net.Stream) !void {
    const allocator = std.heap.page_allocator;
    while (true) {
        const line_owned = (try reader.readUntilDelimiterOrEofAlloc(allocator, '\n', 64 * 1024)) orelse
            return error.NatsClosed;
        defer allocator.free(line_owned);

        const frame = parseNatsLine(line_owned) catch {
            std.log.warn("nats bridge ignored malformed protocol line", .{});
            continue;
        };
        switch (frame) {
            .ping => try stream.writeAll("PONG\r\n"),
            .pong, .info, .ok, .ignore => {},
            .err => |message| {
                std.log.warn("nats server error: {s}", .{message});
                return error.NatsServerError;
            },
            .msg => |m| {
                if (m.size > MAX_FORWARD_BYTES) {
                    try discardExact(reader, m.size + 2);
                    std.log.warn("nats dropped oversized message on {s} ({d} bytes)", .{ m.subject, m.size });
                    continue;
                }
                const raw = try allocator.alloc(u8, m.size + 2);
                defer allocator.free(raw);
                try reader.readNoEof(raw);
                if (raw[m.size] != '\r' or raw[m.size + 1] != '\n') return error.BadNatsFrame;
                if (m.header_size > m.size) return error.BadNatsFrame;
                const payload = raw[m.header_size..m.size];
                // Invalidate before notifying clients so their refetch sees new rows.
                hub.cache.invalidate();
                hub.broadcastBinary(payload);
            },
        }
    }
}

test "parseNatsUrl supports nats scheme, default port and rejects others" {
    const a = parseNatsUrl("nats://127.0.0.1:4222").?;
    try std.testing.expectEqualStrings("127.0.0.1", a.host);
    try std.testing.expectEqual(@as(u16, 4222), a.port);

    const b = parseNatsUrl("nats://localhost").?;
    try std.testing.expectEqualStrings("localhost", b.host);
    try std.testing.expectEqual(@as(u16, 4222), b.port);

    const c = parseNatsUrl("10.0.0.5:4333").?;
    try std.testing.expectEqualStrings("10.0.0.5", c.host);
    try std.testing.expectEqual(@as(u16, 4333), c.port);

    try std.testing.expect(parseNatsUrl("") == null);
    try std.testing.expect(parseNatsUrl("tls://127.0.0.1:4222") == null);
    try std.testing.expect(parseNatsUrl("nats://127.0.0.1:notaport") == null);
    try std.testing.expect(parseNatsUrl("nats://:4222") == null);
}

test "parseNatsLine parses MSG and HMSG with optional reply" {
    const msg = try parseNatsLine("MSG nexus.telemetry.v1.attack.l3 1 128\r\n");
    try std.testing.expect(msg == .msg);
    try std.testing.expectEqualStrings("nexus.telemetry.v1.attack.l3", msg.msg.subject);
    try std.testing.expectEqualStrings("1", msg.msg.sid);
    try std.testing.expect(msg.msg.reply == null);
    try std.testing.expectEqual(@as(usize, 128), msg.msg.size);
    try std.testing.expectEqual(@as(usize, 0), msg.msg.header_size);

    const with_reply = try parseNatsLine("MSG subj 9 _INBOX.42 17");
    try std.testing.expectEqualStrings("_INBOX.42", with_reply.msg.reply.?);
    try std.testing.expectEqual(@as(usize, 17), with_reply.msg.size);

    const hmsg = try parseNatsLine("HMSG nexus.telemetry.v1.geo 1 32 132");
    try std.testing.expectEqual(@as(usize, 132), hmsg.msg.size);
    try std.testing.expectEqual(@as(usize, 32), hmsg.msg.header_size);

    const hmsg_reply = try parseNatsLine("HMSG subj 1 reply 10 20");
    try std.testing.expectEqualStrings("reply", hmsg_reply.msg.reply.?);
    try std.testing.expectEqual(@as(usize, 10), hmsg_reply.msg.header_size);
    try std.testing.expectEqual(@as(usize, 20), hmsg_reply.msg.size);

    try std.testing.expectError(error.BadNatsLine, parseNatsLine("MSG only two"));
    try std.testing.expectError(error.BadNatsLine, parseNatsLine("HMSG subj 1 40 20"));
}

test "parseNatsLine handles control frames and errors" {
    try std.testing.expect(try parseNatsLine("PING\r\n") == .ping);
    try std.testing.expect(try parseNatsLine("PONG") == .pong);
    try std.testing.expect(try parseNatsLine("INFO {\"server_id\":\"x\"}") == .info);
    try std.testing.expect(try parseNatsLine("+OK") == .ok);
    const err_frame = try parseNatsLine("-ERR 'Authorization Violation'");
    try std.testing.expect(err_frame == .err);
    try std.testing.expect(std.mem.indexOf(u8, err_frame.err, "Authorization") != null);
    try std.testing.expect(try parseNatsLine("") == .ignore);
}

test "bounded outbound queue drains in order and drops overflow frames" {
    var cache = cache_mod.OverviewCache.init(std.testing.allocator);
    defer cache.deinit();
    var hub = Hub.init(std.testing.allocator, &cache, "nats://127.0.0.1:4222", true);
    defer hub.deinit();

    const client = try hub.registerClient();
    try std.testing.expectEqual(@as(usize, 1), hub.clients.items.len);

    hub.broadcastBinary("abc");
    hub.broadcastText("de");
    const batch = (try client.takePending()) orelse return error.TestExpectedFrames;
    try std.testing.expectEqual(@as(usize, 2), batch.len);
    try std.testing.expectEqual(ws.opcode_binary, batch[0].opcode);
    try std.testing.expectEqualStrings("abc", batch[0].payload);
    try std.testing.expectEqual(ws.opcode_text, batch[1].opcode);
    try std.testing.expectEqualStrings("de", batch[1].payload);
    hub.freeFrames(batch);
    try std.testing.expect((try client.takePending()) == null);

    var i: usize = 0;
    while (i < MAX_QUEUED_FRAMES + 3) : (i += 1) {
        hub.broadcastBinary("frame");
    }
    try std.testing.expectEqual(@as(u64, 3), hub.dropped_frames.load(.monotonic));
    const overflow_batch = (try client.takePending()) orelse return error.TestExpectedFrames;
    try std.testing.expectEqual(@as(usize, MAX_QUEUED_FRAMES), overflow_batch.len);
    hub.freeFrames(overflow_batch);
    try std.testing.expectEqual(@as(u64, 3), hub.dropped_frames.load(.monotonic));

    hub.removeClient(client);
    try std.testing.expectEqual(@as(usize, 0), hub.clients.items.len);
}
