//! Minimal HTTP/1.1 request-head parser and small helpers shared by the NEXUS
//! gateway handlers. Deliberately limited to what the gateway needs: one
//! request per connection (`Connection: close`), no request bodies, and raw
//! stream ownership handed to the WebSocket session after the 101 response.
const std = @import("std");

pub const max_head_bytes: usize = 16 * 1024;
pub const max_headers: usize = 64;
pub const max_target_bytes: usize = 8 * 1024;
pub const max_method_bytes: usize = 16;

pub const Header = struct {
    name: []const u8,
    value: []const u8,
};

pub const Request = struct {
    method: []const u8,
    target: []const u8,
    path: []const u8,
    query: []const u8,
    version: []const u8,
    headers: [max_headers]Header,
    header_count: usize,

    /// First header with a case-insensitive matching name.
    pub fn header(self: *const Request, name: []const u8) ?[]const u8 {
        var i: usize = 0;
        while (i < self.header_count) : (i += 1) {
            if (std.ascii.eqlIgnoreCase(self.headers[i].name, name)) {
                return self.headers[i].value;
            }
        }
        return null;
    }

    /// True if any header with this name contains `token` as a comma-separated
    /// token (case-insensitive, optional whitespace around tokens). RFC 7230
    /// allows `Connection: keep-alive, Upgrade`; using only the first value
    /// would miss Upgrade when a client or proxy sends it second.
    pub fn hasHeaderToken(self: *const Request, name: []const u8, token: []const u8) bool {
        var i: usize = 0;
        while (i < self.header_count) : (i += 1) {
            if (!std.ascii.eqlIgnoreCase(self.headers[i].name, name)) continue;
            var parts = std.mem.splitScalar(u8, self.headers[i].value, ',');
            while (parts.next()) |part| {
                const trimmed = std.mem.trim(u8, part, " \t");
                if (std.ascii.eqlIgnoreCase(trimmed, token)) return true;
            }
        }
        return false;
    }
};

fn isTokenChar(c: u8) bool {
    if (std.ascii.isAlphanumeric(c)) return true;
    return switch (c) {
        '!', '#', '$', '%', '&', '\'', '*', '+', '-', '.', '^', '_', '`', '|', '~' => true,
        else => false,
    };
}

fn isToken(s: []const u8) bool {
    if (s.len == 0) return false;
    for (s) |c| {
        if (!isTokenChar(c)) return false;
    }
    return true;
}

/// Parse the request line and header block. `head` must end with CRLFCRLF.
/// Returned slices point into `head`.
pub fn parseHead(head: []const u8) !Request {
    const end = std.mem.indexOf(u8, head, "\r\n\r\n") orelse return error.InvalidHeader;
    const block = head[0..end];

    var lines = std.mem.splitSequence(u8, block, "\r\n");
    const request_line = lines.next() orelse return error.InvalidRequestLine;

    const sp1 = std.mem.indexOfScalar(u8, request_line, ' ') orelse return error.InvalidRequestLine;
    const method = request_line[0..sp1];
    if (method.len == 0 or method.len > max_method_bytes or !isToken(method)) return error.InvalidMethod;

    const rest = request_line[sp1 + 1 ..];
    const sp2 = std.mem.indexOfScalar(u8, rest, ' ') orelse return error.InvalidRequestLine;
    const target = rest[0..sp2];
    const version = rest[sp2 + 1 ..];

    if (target.len == 0 or target.len > max_target_bytes or target[0] != '/') return error.InvalidTarget;
    for (target) |c| {
        // Raw spaces cannot appear (they delimit the request line), and control
        // bytes or DEL are never valid in an origin-form target.
        if (c < 0x21 or c == 0x7f) return error.InvalidTarget;
    }

    if (!std.mem.eql(u8, version, "HTTP/1.1") and !std.mem.eql(u8, version, "HTTP/1.0")) {
        return error.UnsupportedVersion;
    }

    var headers: [max_headers]Header = std.mem.zeroes([max_headers]Header);
    var header_count: usize = 0;
    while (lines.next()) |line| {
        if (line.len == 0) return error.InvalidHeader;
        const colon = std.mem.indexOfScalar(u8, line, ':') orelse return error.InvalidHeader;
        if (colon == 0) return error.InvalidHeader;
        const name = line[0..colon];
        if (!isToken(name)) return error.InvalidHeader;
        const value = std.mem.trim(u8, line[colon + 1 ..], " \t");
        for (value) |c| {
            if ((c < 0x20 and c != '\t') or c == 0x7f) return error.InvalidHeader;
        }
        if (header_count >= max_headers) return error.TooManyHeaders;
        headers[header_count] = .{ .name = name, .value = value };
        header_count += 1;
    }

    var path = target;
    var query: []const u8 = "";
    if (std.mem.indexOfScalar(u8, target, '?')) |qmark| {
        path = target[0..qmark];
        query = target[qmark + 1 ..];
    }

    return .{
        .method = method,
        .target = target,
        .path = path,
        .query = query,
        .version = version,
        .headers = headers,
        .header_count = header_count,
    };
}

fn hexValue(c: u8) ?u8 {
    return switch (c) {
        '0'...'9' => c - '0',
        'a'...'f' => c - 'a' + 10,
        'A'...'F' => c - 'A' + 10,
        else => null,
    };
}

/// Percent-decode `input`. In query strings (`plus_as_space = true`) `+`
/// becomes a space; in path segments it is kept literally.
pub fn percentDecode(allocator: std.mem.Allocator, input: []const u8, plus_as_space: bool) ![]u8 {
    var out = std.ArrayList(u8).init(allocator);
    errdefer out.deinit();
    try out.ensureTotalCapacity(input.len);
    var i: usize = 0;
    while (i < input.len) {
        const c = input[i];
        if (c == '%') {
            if (i + 2 >= input.len) return error.InvalidPercentEncoding;
            const hi = hexValue(input[i + 1]) orelse return error.InvalidPercentEncoding;
            const lo = hexValue(input[i + 2]) orelse return error.InvalidPercentEncoding;
            try out.append((hi << 4) | lo);
            i += 3;
        } else if (plus_as_space and c == '+') {
            try out.append(' ');
            i += 1;
        } else {
            try out.append(c);
            i += 1;
        }
    }
    return out.toOwnedSlice();
}

pub const QueryParam = struct {
    key: []const u8,
    value: []const u8,
};

/// Decoded query parameters in wire order. Allocations belong to `allocator`
/// (normally the per-request arena).
pub const Query = struct {
    params: []QueryParam,

    pub fn parse(allocator: std.mem.Allocator, raw: []const u8) !Query {
        var list = std.ArrayList(QueryParam).init(allocator);
        errdefer list.deinit();
        if (raw.len > 0) {
            var pairs = std.mem.splitScalar(u8, raw, '&');
            while (pairs.next()) |pair| {
                if (pair.len == 0) continue;
                const eq = std.mem.indexOfScalar(u8, pair, '=');
                const raw_key = if (eq) |idx| pair[0..idx] else pair;
                const raw_value = if (eq) |idx| pair[idx + 1 ..] else "";
                const key = try percentDecode(allocator, raw_key, true);
                const value = try percentDecode(allocator, raw_value, true);
                try list.append(.{ .key = key, .value = value });
            }
        }
        return .{ .params = try list.toOwnedSlice() };
    }

    pub fn get(self: *const Query, name: []const u8) ?[]const u8 {
        for (self.params) |param| {
            if (std.mem.eql(u8, param.key, name)) return param.value;
        }
        return null;
    }
};

/// Copy a request-derived string into `buf`, replacing bytes that are not
/// printable ASCII (or that would need escaping in the structured log line).
/// Returns a slice that is always safe to place inside a JSON string literal.
pub fn sanitizeForLog(buf: []u8, src: []const u8) []const u8 {
    const n = @min(buf.len, src.len);
    for (src[0..n], 0..) |c, i| {
        buf[i] = if (c < 0x20 or c > 0x7e or c == '"' or c == '\\') '?' else c;
    }
    return buf[0..n];
}

pub fn statusText(status: u16) []const u8 {
    return switch (status) {
        101 => "Switching Protocols",
        200 => "OK",
        204 => "No Content",
        400 => "Bad Request",
        404 => "Not Found",
        405 => "Method Not Allowed",
        431 => "Request Header Fields Too Large",
        500 => "Internal Server Error",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        else => "Response",
    };
}

test "parseHead parses request line, path, query and repeated connection tokens" {
    const raw =
        "GET /api/v1/overview?x=1 HTTP/1.1\r\n" ++
        "Host: 127.0.0.1:8080\r\n" ++
        "Connection: keep-alive, Upgrade\r\n" ++
        "Upgrade: WebSocket\r\n" ++
        "traceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01\r\n\r\n";
    const req = try parseHead(raw);
    try std.testing.expectEqualStrings("GET", req.method);
    try std.testing.expectEqualStrings("/api/v1/overview", req.path);
    try std.testing.expectEqualStrings("x=1", req.query);
    try std.testing.expectEqualStrings("HTTP/1.1", req.version);
    try std.testing.expectEqual(@as(usize, 4), req.header_count);
    try std.testing.expectEqualStrings("127.0.0.1:8080", req.header("HOST").?);
    try std.testing.expectEqualStrings("WebSocket", req.header("upgrade").?);
    try std.testing.expect(req.hasHeaderToken("connection", "upgrade"));
    try std.testing.expect(req.hasHeaderToken("connection", "keep-alive"));
    try std.testing.expect(!req.hasHeaderToken("connection", "close"));
    try std.testing.expect(req.header("missing") == null);
}

test "parseHead rejects malformed request lines, headers and versions" {
    try std.testing.expectError(error.InvalidRequestLine, parseHead("BADREQUESTLINE\r\n\r\n"));
    try std.testing.expectError(error.InvalidRequestLine, parseHead("GET\r\n\r\n"));
    try std.testing.expectError(error.InvalidMethod, parseHead("G@T / HTTP/1.1\r\n\r\n"));
    try std.testing.expectError(error.InvalidTarget, parseHead("GET relative HTTP/1.1\r\n\r\n"));
    try std.testing.expectError(error.InvalidTarget, parseHead("GET /bad\x01path HTTP/1.1\r\n\r\n"));
    try std.testing.expectError(error.UnsupportedVersion, parseHead("GET / HTTP/2.0\r\n\r\n"));
    try std.testing.expectError(error.InvalidHeader, parseHead("GET / HTTP/1.1\r\nNoColon\r\n\r\n"));
    try std.testing.expectError(error.InvalidHeader, parseHead("GET / HTTP/1.1\r\nBad Header: x\r\n\r\n"));
    try std.testing.expectError(error.InvalidHeader, parseHead("GET / HTTP/1.1\r\n: value\r\n\r\n"));
    const empty_value = try parseHead("GET / HTTP/1.1\r\nEmpty:\r\n\r\n");
    try std.testing.expectEqualStrings("", empty_value.header("empty").?);
    try std.testing.expectError(error.InvalidHeader, parseHead("GET / HTTP/1.1\r\nX: a\r\n"));
}

test "parseHead enforces the header count bound" {
    var raw = std.ArrayList(u8).init(std.testing.allocator);
    defer raw.deinit();
    try raw.appendSlice("GET /api/v1/health HTTP/1.1\r\n");
    var i: usize = 0;
    while (i < max_headers) : (i += 1) {
        try raw.writer().print("X-H{d}: v\r\n", .{i});
    }
    try raw.appendSlice("\r\n");
    const req = try parseHead(raw.items);
    try std.testing.expectEqual(@as(usize, max_headers), req.header_count);
    try raw.insertSlice(13, "XD: y\r\n");

    // One more header than allowed must be rejected. Rebuild cleanly around the
    // base request line so the only difference is the header count.
    var too_many = std.ArrayList(u8).init(std.testing.allocator);
    defer too_many.deinit();
    try too_many.appendSlice("GET /api/v1/health HTTP/1.1\r\n");
    i = 0;
    while (i < max_headers + 1) : (i += 1) {
        try too_many.writer().print("X-H{d}: v\r\n", .{i});
    }
    try too_many.appendSlice("\r\n");
    try std.testing.expectError(error.TooManyHeaders, parseHead(too_many.items));
}

test "percentDecode decodes escapes and treats plus according to context" {
    const path_key = try percentDecode(std.testing.allocator, "attacks.layer7%2Erequests.global", false);
    defer std.testing.allocator.free(path_key);
    try std.testing.expectEqualStrings("attacks.layer7.requests.global", path_key);

    const plus_path = try percentDecode(std.testing.allocator, "a+b", false);
    defer std.testing.allocator.free(plus_path);
    try std.testing.expectEqualStrings("a+b", plus_path);

    const query_val = try percentDecode(std.testing.allocator, "a+b%20c", true);
    defer std.testing.allocator.free(query_val);
    try std.testing.expectEqualStrings("a b c", query_val);

    try std.testing.expectError(error.InvalidPercentEncoding, percentDecode(std.testing.allocator, "%", true));
    try std.testing.expectError(error.InvalidPercentEncoding, percentDecode(std.testing.allocator, "%2", true));
    try std.testing.expectError(error.InvalidPercentEncoding, percentDecode(std.testing.allocator, "%zz", true));
}

test "Query parses decoded pairs and returns the first matching value" {
    const arena = std.testing.allocator;
    const q = try Query.parse(arena, "from=100&to=200&limit=5&flag&key=attacks.layer7.requests.global&limit=9");
    defer {
        for (q.params) |param| {
            arena.free(@constCast(param.key));
            arena.free(@constCast(param.value));
        }
        arena.free(q.params);
    }
    try std.testing.expectEqualStrings("100", q.get("from").?);
    try std.testing.expectEqualStrings("200", q.get("to").?);
    try std.testing.expectEqualStrings("5", q.get("limit").?);
    try std.testing.expectEqualStrings("", q.get("flag").?);
    try std.testing.expect(q.get("missing") == null);

    const empty = try Query.parse(arena, "");
    try std.testing.expectEqual(@as(usize, 0), empty.params.len);
    arena.free(empty.params);
}

test "sanitizeForLog keeps only printable JSON-safe ASCII and bounds length" {
    var buf: [4]u8 = undefined;
    const out = sanitizeForLog(&buf, "a\"b\\c\x01def");
    try std.testing.expectEqual(@as(usize, 4), out.len);
    try std.testing.expectEqualStrings("a?b?", out);
}

test "statusText covers gateway statuses" {
    try std.testing.expectEqualStrings("OK", statusText(200));
    try std.testing.expectEqualStrings("No Content", statusText(204));
    try std.testing.expectEqualStrings("Bad Gateway", statusText(502));
    try std.testing.expectEqualStrings("Service Unavailable", statusText(503));
}
