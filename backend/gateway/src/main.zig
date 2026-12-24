//! NEXUS Zig API gateway.
//!
//! One HTTP/1.1 request per TCP connection (`Connection: close`), except
//! `/api/v1/stream` which upgrades to RFC 6455 and hands the raw stream to the
//! NATS-to-WebSocket hub. Every response carries CORS, nosniff and W3C trace
//! headers, and every routed request emits one structured JSON log line.
const std = @import("std");
const builtin = @import("builtin");
const http = @import("http.zig");
const config_mod = @import("config.zig");
const cache_mod = @import("cache.zig");
const ch_mod = @import("clickhouse.zig");
const overview = @import("overview.zig");
const responses = @import("responses.zig");
const trace_mod = @import("trace.zig");
const hub_mod = @import("hub.zig");
const ws = @import("ws.zig");

const VERSION = "0.1.0";
const SCHEMA_VERSION: u32 = 1;
const JSON_CT = "application/json; charset=utf-8";
const ARROW_CT = "application/vnd.apache.arrow.stream";
const PROBE_TTL_MS: i64 = 2_000;
const DAY_MS: i64 = 86_400_000;
const THREAD_STACK_BYTES: usize = 1024 * 1024;
/// Per-socket receive/send timeout. Bounds how long a slow or idle client can
/// hold a connection thread while sending headers or a WebSocket frame, or
/// while refusing to read what the gateway sends it.
const SOCKET_TIMEOUT_MS: u32 = 10_000;
/// Upper bound on concurrent connection threads (HTTP requests plus
/// WebSocket sessions). Connections beyond it get an immediate 503.
const MAX_CONNECTIONS: u32 = 512;

const BODY_BAD_REQUEST = "{\"error\":\"bad_request\"}";
const BODY_BAD_WS = "{\"error\":\"bad_websocket_upgrade\"}";
const BODY_NOT_FOUND = "{\"error\":\"not_found\"}";
const BODY_METHOD = "{\"error\":\"method_not_allowed\"}";
const BODY_UNKNOWN_SERIES = "{\"error\":\"unknown_series_key\"}";
const BODY_CH_UNAVAILABLE = "{\"error\":\"clickhouse_unavailable\"}";
const BODY_BAD_UPSTREAM = "{\"error\":\"invalid_upstream_payload\"}";
const BODY_INTERNAL = "{\"error\":\"internal_error\"}";
const BODY_HEADERS_TOO_LARGE = "{\"error\":\"headers_too_large\"}";
const OVERLOADED_RESPONSE = "HTTP/1.1 503 Service Unavailable\r\n" ++
    "Content-Type: application/json; charset=utf-8\r\n" ++
    "Content-Length: 20\r\nConnection: close\r\nRetry-After: 1\r\n\r\n" ++
    "{\"error\":\"overload\"}";
const WS_HELLO = "{\"type\":\"hello\",\"schema_version\":1}";

const Response = struct {
    status: u16 = 200,
    content_type: ?[]const u8 = JSON_CT,
    body: []const u8 = "",
    cache: []const u8 = "bypass",
    allow: ?[]const u8 = null,
};

const AppState = struct {
    allocator: std.mem.Allocator,
    config: config_mod.Config,
    ch: ch_mod.ClickHouse,
    cache: cache_mod.OverviewCache,
    hub: hub_mod.Hub,
    probe_mutex: std.Thread.Mutex,
    probe_at_ms: i64,
    probe_up: bool,
    log_mutex: std.Thread.Mutex,
    active_connections: std.atomic.Value(u32),

    fn logLine(self: *AppState, comptime fmt: []const u8, args: anytype) void {
        self.log_mutex.lock();
        defer self.log_mutex.unlock();
        std.debug.print(fmt ++ "\n", args);
    }

    fn clickhouseState(self: *AppState) []const u8 {
        if (!self.ch.enabled) return "unconfigured";
        self.probe_mutex.lock();
        defer self.probe_mutex.unlock();
        const now = nowMs();
        if (self.probe_at_ms != 0 and now >= self.probe_at_ms and now - self.probe_at_ms < PROBE_TTL_MS) {
            return if (self.probe_up) "up" else "down";
        }
        const up = self.ch.ping(std.heap.page_allocator);
        self.probe_at_ms = now;
        self.probe_up = up;
        return if (up) "up" else "down";
    }

    fn natsState(self: *AppState) []const u8 {
        if (!self.hub.nats_enabled) return "unconfigured";
        return if (self.hub.isUpstreamConnected()) "up" else "down";
    }
};

fn nowMs() i64 {
    return std.time.milliTimestamp();
}

fn isApiPath(path: []const u8) bool {
    if (std.mem.eql(u8, path, "/api/v1")) return true;
    return std.mem.startsWith(u8, path, "/api/v1/");
}

fn readRequestHead(stream: std.net.Stream, buf: []u8) !?[]u8 {
    var used: usize = 0;
    while (used < buf.len) {
        // Read in small chunks so a WebSocket client that pipelines its first
        // frame is less likely to have frame bytes consumed with the handshake.
        const n = stream.read(buf[used..@min(buf.len, used + 1024)]) catch return if (used == 0) null else error.IncompleteRequest;
        if (n == 0) {
            if (used == 0) return null;
            return error.IncompleteRequest;
        }
        used += n;
        if (std.mem.indexOf(u8, buf[0..used], "\r\n\r\n")) |idx| {
            return buf[0 .. idx + 4];
        }
    }
    return error.HeadersTooLarge;
}

fn writeHttpResponse(
    stream: std.net.Stream,
    resp: Response,
    tr: *const trace_mod.TraceContext,
    allocator: std.mem.Allocator,
) !void {
    var head = std.ArrayList(u8).init(allocator);
    errdefer head.deinit();
    const w = head.writer();

    var tp_buf: [55]u8 = undefined;
    const tp = tr.traceparent(&tp_buf);

    try w.print("HTTP/1.1 {d} {s}\r\n", .{ resp.status, http.statusText(resp.status) });
    if (resp.content_type) |ct| {
        try w.print("Content-Type: {s}\r\n", .{ct});
    }
    try w.print("Content-Length: {d}\r\n", .{resp.body.len});
    try w.writeAll("Connection: close\r\n");
    try w.writeAll("Access-Control-Allow-Origin: *\r\n");
    try w.writeAll("Access-Control-Allow-Methods: GET, OPTIONS\r\n");
    try w.writeAll("Access-Control-Allow-Headers: Content-Type, traceparent\r\n");
    try w.writeAll("Access-Control-Expose-Headers: traceparent, X-Nexus-Trace-Id\r\n");
    try w.writeAll("X-Content-Type-Options: nosniff\r\n");
    try w.writeAll("Cache-Control: no-store\r\n");
    if (resp.allow) |allow| {
        try w.print("Allow: {s}\r\n", .{allow});
    }
    try w.print("traceparent: {s}\r\n", .{tp});
    try w.print("X-Nexus-Trace-Id: {s}\r\n\r\n", .{tr.trace_id[0..]});

    try stream.writeAll(head.items);
    if (resp.body.len > 0) try stream.writeAll(resp.body);
}

fn logRequest(
    state: *AppState,
    req: *const http.Request,
    tr: *const trace_mod.TraceContext,
    status: u16,
    started_ns: i128,
    cache_label: []const u8,
) void {
    const elapsed_ns = std.time.nanoTimestamp() - started_ns;
    const dur_ms: f64 = @as(f64, @floatFromInt(@max(elapsed_ns, 0))) / 1_000_000.0;
    var method_buf: [http.max_method_bytes]u8 = undefined;
    var path_buf: [220]u8 = undefined;
    const method = http.sanitizeForLog(&method_buf, req.method);
    const path = http.sanitizeForLog(&path_buf, req.path);
    state.logLine(
        "{{\"ts\":{d},\"level\":\"info\",\"msg\":\"request\",\"trace_id\":\"{s}\",\"span_id\":\"{s}\",\"method\":\"{s}\",\"path\":\"{s}\",\"status\":{d},\"duration_ms\":{d:.3},\"cache\":\"{s}\"}}",
        .{ nowMs(), tr.trace_id[0..], tr.span_id[0..], method, path, status, dur_ms, cache_label },
    );
}

fn finishResponse(
    state: *AppState,
    stream: std.net.Stream,
    req: *const http.Request,
    tr: *const trace_mod.TraceContext,
    started_ns: i128,
    resp: Response,
    allocator: std.mem.Allocator,
) void {
    writeHttpResponse(stream, resp, tr, allocator) catch |err| {
        state.logLine(
            "{{\"ts\":{d},\"level\":\"warn\",\"msg\":\"response_write_failed\",\"trace_id\":\"{s}\",\"error\":\"{s}\"}}",
            .{ nowMs(), tr.trace_id[0..], @errorName(err) },
        );
    };
    logRequest(state, req, tr, resp.status, started_ns, resp.cache);
}

fn sendEarlyError(state: *AppState, stream: std.net.Stream, status: u16, body: []const u8, allocator: std.mem.Allocator) void {
    const tr = trace_mod.TraceContext.generate();
    writeHttpResponse(stream, .{ .status = status, .body = body }, &tr, allocator) catch {
        state.logLine("{{\"ts\":{d},\"level\":\"warn\",\"msg\":\"early_error_write_failed\",\"status\":{d}}}", .{ nowMs(), status });
    };
}

fn errorResponse(status: u16, body: []const u8) Response {
    return .{ .status = status, .body = body, .cache = "bypass" };
}

fn healthResponse(state: *AppState, arena: std.mem.Allocator) !Response {
    const ch_state = state.clickhouseState();
    const nats_state = state.natsState();
    const healthy = std.mem.eql(u8, ch_state, "up") and !std.mem.eql(u8, nats_state, "down");
    const status: []const u8 = if (healthy) "ok" else "degraded";
    const stats = state.cache.stats();

    var out = std.ArrayList(u8).init(arena);
    errdefer out.deinit();
    const w = out.writer();
    try w.writeAll("{\"status\":");
    try std.json.stringify(status, .{}, w);
    try w.writeAll(",\"service\":\"nexus-gateway\",\"version\":\"" ++ VERSION ++ "\",\"schema_version\":");
    try w.print("{d}", .{SCHEMA_VERSION});
    try w.print(",\"now_ms\":{d}", .{nowMs()});
    try w.writeAll(",\"dependencies\":{\"clickhouse\":");
    try std.json.stringify(ch_state, .{}, w);
    try w.writeAll(",\"nats\":");
    try std.json.stringify(nats_state, .{}, w);
    try w.writeAll("},\"cache\":{\"entries\":");
    try w.print("{d}", .{stats.entries});
    try w.writeAll(",\"hits\":");
    try w.print("{d}", .{stats.hits});
    try w.writeAll(",\"misses\":");
    try w.print("{d}", .{stats.misses});
    try w.writeAll("}}");
    return .{ .body = try out.toOwnedSlice() };
}

fn metaResponse(arena: std.mem.Allocator) !Response {
    var out = std.ArrayList(u8).init(arena);
    errdefer out.deinit();
    const w = out.writer();
    try w.writeAll("{\"service\":\"nexus-gateway\",\"version\":\"" ++ VERSION ++ "\",\"schema_version\":");
    try w.print("{d}", .{SCHEMA_VERSION});
    try w.writeAll(",\"protocol_version\":1");
    try w.print(",\"now_ms\":{d}", .{nowMs()});
    try w.writeAll(",\"data_source\":{\"name\":\"Public live feeds\",\"documentation\":\"https://github.com/hass-nation/nexus-threat-radar/blob/main/docs/data-provenance.md\",\"notice\":");
    try std.json.stringify(overview.notice, .{}, w);
    try w.writeAll("},\"endpoints\":[\"/api/v1/health\",\"/api/v1/meta\",\"/api/v1/overview\",\"/api/v1/replay\",\"/api/v1/series/{key}\",\"/api/v1/export/series.arrow\",\"/api/v1/stream\"],\"transport\":\"websocket_fallback\"}");
    return .{ .body = try out.toOwnedSlice() };
}

fn overviewResponse(state: *AppState, arena: std.mem.Allocator) !Response {
    const now = nowMs();
    const epoch_at_start = state.cache.currentEpoch();
    if (try state.cache.get(now, arena)) |hit| {
        return .{ .body = hit, .cache = "hit" };
    }

    const body = try overview.build(arena, &state.ch, now, state.config.stale_after_ms);
    const stored = state.cache.putIfEpoch(body, now, state.config.cache_ttl_ms, epoch_at_start) catch false;
    _ = stored;
    return .{ .body = body, .cache = "miss" };
}

fn upstreamFailure(state: *AppState, endpoint: []const u8, err: anyerror) void {
    state.logLine(
        "{{\"ts\":{d},\"level\":\"warn\",\"msg\":\"upstream_query_failed\",\"endpoint\":\"{s}\",\"error\":\"{s}\"}}",
        .{ nowMs(), endpoint, @errorName(err) },
    );
}

fn seriesResponse(state: *AppState, req: *const http.Request, arena: std.mem.Allocator) !Response {
    const prefix = "/api/v1/series/";
    const raw_key = req.path[prefix.len..];
    if (raw_key.len == 0 or std.mem.indexOfScalar(u8, raw_key, '/') != null) {
        return errorResponse(400, BODY_UNKNOWN_SERIES);
    }
    const key = http.percentDecode(arena, raw_key, false) catch return errorResponse(400, BODY_UNKNOWN_SERIES);
    if (!responses.isAllowedSeriesKey(key)) return errorResponse(400, BODY_UNKNOWN_SERIES);

    const query = http.Query.parse(arena, req.query) catch return errorResponse(400, BODY_BAD_REQUEST);
    var from: ?i64 = null;
    var to: ?i64 = null;
    if (query.get("from")) |raw| {
        from = responses.parseNonNegativeInt(raw) orelse return errorResponse(400, BODY_BAD_REQUEST);
    }
    if (query.get("to")) |raw| {
        to = responses.parseNonNegativeInt(raw) orelse return errorResponse(400, BODY_BAD_REQUEST);
    }
    const limit: u32 = if (query.get("limit")) |raw|
        responses.parseLimit(raw, 20_000) orelse return errorResponse(400, BODY_BAD_REQUEST)
    else
        5000;
    if (from != null and to != null and from.? > to.?) return errorResponse(400, BODY_BAD_REQUEST);

    if (!state.ch.enabled) return errorResponse(503, BODY_CH_UNAVAILABLE);
    var sql_buf: [1024]u8 = undefined;
    const sql = responses.buildSeriesSql(&sql_buf, key, from, to, limit) catch return errorResponse(500, BODY_INTERNAL);
    const raw = state.ch.query(arena, sql, 16 * 1024 * 1024) catch |err| {
        upstreamFailure(state, "series", err);
        return errorResponse(503, BODY_CH_UNAVAILABLE);
    };
    const body = responses.buildSeriesResponse(arena, key, from, to, raw) catch |err| {
        upstreamFailure(state, "series_parse", err);
        return errorResponse(502, BODY_BAD_UPSTREAM);
    };
    return .{ .body = body, .cache = "bypass" };
}

fn replayResponse(state: *AppState, req: *const http.Request, arena: std.mem.Allocator) !Response {
    const query = http.Query.parse(arena, req.query) catch return errorResponse(400, BODY_BAD_REQUEST);
    const now = nowMs();
    var from: ?i64 = null;
    var to: ?i64 = null;
    if (query.get("from")) |raw| {
        from = responses.parseNonNegativeInt(raw) orelse return errorResponse(400, BODY_BAD_REQUEST);
    }
    if (query.get("to")) |raw| {
        to = responses.parseNonNegativeInt(raw) orelse return errorResponse(400, BODY_BAD_REQUEST);
    }
    const limit: u32 = if (query.get("limit")) |raw|
        responses.parseLimit(raw, 1000) orelse return errorResponse(400, BODY_BAD_REQUEST)
    else
        200;

    const resolved_to = to orelse now;
    const resolved_from = from orelse @max(resolved_to - DAY_MS, 0);
    if (resolved_from > resolved_to) return errorResponse(400, BODY_BAD_REQUEST);

    if (!state.ch.enabled) return errorResponse(503, BODY_CH_UNAVAILABLE);
    var sql_buf: [1024]u8 = undefined;
    const sql = responses.buildReplaySql(&sql_buf, resolved_from, resolved_to, limit) catch return errorResponse(500, BODY_INTERNAL);
    const raw = state.ch.query(arena, sql, 32 * 1024 * 1024) catch |err| {
        upstreamFailure(state, "replay", err);
        return errorResponse(503, BODY_CH_UNAVAILABLE);
    };
    const body = responses.buildReplayResponse(arena, resolved_from, resolved_to, raw) catch |err| {
        upstreamFailure(state, "replay_parse", err);
        return errorResponse(502, BODY_BAD_UPSTREAM);
    };
    return .{ .body = body, .cache = "bypass" };
}

fn arrowResponse(state: *AppState, req: *const http.Request, arena: std.mem.Allocator) !Response {
    const query = http.Query.parse(arena, req.query) catch return errorResponse(400, BODY_BAD_REQUEST);
    const raw_key = query.get("key") orelse return errorResponse(400, BODY_UNKNOWN_SERIES);
    const key = http.percentDecode(arena, raw_key, true) catch return errorResponse(400, BODY_UNKNOWN_SERIES);
    if (!responses.isAllowedSeriesKey(key)) return errorResponse(400, BODY_UNKNOWN_SERIES);

    if (!state.ch.enabled) return errorResponse(503, BODY_CH_UNAVAILABLE);
    var sql_buf: [1024]u8 = undefined;
    const sql = responses.buildArrowSql(&sql_buf, key) catch return errorResponse(500, BODY_INTERNAL);
    const raw = state.ch.query(arena, sql, 64 * 1024 * 1024) catch |err| {
        upstreamFailure(state, "export_arrow", err);
        return errorResponse(503, BODY_CH_UNAVAILABLE);
    };
    return .{ .status = 200, .content_type = ARROW_CT, .body = raw, .cache = "bypass" };
}

fn routeGet(state: *AppState, req: *const http.Request, arena: std.mem.Allocator) !Response {
    const path = req.path;
    if (std.mem.eql(u8, path, "/api/v1/health")) return healthResponse(state, arena);
    if (std.mem.eql(u8, path, "/api/v1/meta")) return metaResponse(arena);
    if (std.mem.eql(u8, path, "/api/v1/overview")) return overviewResponse(state, arena);
    if (std.mem.eql(u8, path, "/api/v1/replay")) return replayResponse(state, req, arena);
    if (std.mem.startsWith(u8, path, "/api/v1/series/")) return seriesResponse(state, req, arena);
    if (std.mem.eql(u8, path, "/api/v1/export/series.arrow")) return arrowResponse(state, req, arena);
    return errorResponse(404, BODY_NOT_FOUND);
}

fn writeWebSocketHandshake(
    stream: std.net.Stream,
    accept_key: []const u8,
    tr: *const trace_mod.TraceContext,
    allocator: std.mem.Allocator,
) !void {
    var head = std.ArrayList(u8).init(allocator);
    errdefer head.deinit();
    const w = head.writer();
    var tp_buf: [55]u8 = undefined;
    const tp = tr.traceparent(&tp_buf);
    try w.writeAll("HTTP/1.1 101 Switching Protocols\r\n");
    try w.writeAll("Upgrade: websocket\r\n");
    try w.writeAll("Connection: Upgrade\r\n");
    try w.print("Sec-WebSocket-Accept: {s}\r\n", .{accept_key});
    try w.writeAll("Access-Control-Allow-Origin: *\r\n");
    try w.writeAll("X-Content-Type-Options: nosniff\r\n");
    try w.print("traceparent: {s}\r\n", .{tp});
    try w.print("X-Nexus-Trace-Id: {s}\r\n\r\n", .{tr.trace_id[0..]});
    try stream.writeAll(head.items);
}

/// Validate the upgrade, write the 101 response, then run the session loop.
/// The session thread is the only socket reader and writer: NATS messages and
/// upstream state changes are queued by the hub and drained here. Returns
/// false because the connection thread still owns and closes the socket.
fn handleWebSocket(
    state: *AppState,
    stream: std.net.Stream,
    req: *const http.Request,
    tr: *const trace_mod.TraceContext,
    started_ns: i128,
    arena: std.mem.Allocator,
) bool {
    if (!req.hasHeaderToken("upgrade", "websocket") or !req.hasHeaderToken("connection", "upgrade")) {
        finishResponse(state, stream, req, tr, started_ns, errorResponse(400, BODY_BAD_WS), arena);
        return false;
    }
    const key = req.header("sec-websocket-key") orelse {
        finishResponse(state, stream, req, tr, started_ns, errorResponse(400, BODY_BAD_WS), arena);
        return false;
    };
    if (key.len == 0 or key.len > 128) {
        finishResponse(state, stream, req, tr, started_ns, errorResponse(400, BODY_BAD_WS), arena);
        return false;
    }
    const version = req.header("sec-websocket-version") orelse {
        finishResponse(state, stream, req, tr, started_ns, errorResponse(400, BODY_BAD_WS), arena);
        return false;
    };
    if (!std.mem.eql(u8, std.mem.trim(u8, version, " \t"), "13")) {
        finishResponse(state, stream, req, tr, started_ns, errorResponse(400, BODY_BAD_WS), arena);
        return false;
    }

    const accept = ws.computeAcceptKey(arena, key) catch {
        finishResponse(state, stream, req, tr, started_ns, errorResponse(500, BODY_INTERNAL), arena);
        return false;
    };
    writeWebSocketHandshake(stream, accept, tr, arena) catch |err| {
        state.logLine(
            "{{\"ts\":{d},\"level\":\"warn\",\"msg\":\"ws_handshake_write_failed\",\"trace_id\":\"{s}\",\"error\":\"{s}\"}}",
            .{ nowMs(), tr.trace_id[0..], @errorName(err) },
        );
        logRequest(state, req, tr, 101, started_ns, "bypass");
        return false;
    };
    logRequest(state, req, tr, 101, started_ns, "bypass");

    const client = state.hub.registerClient() catch |err| {
        state.logLine(
            "{{\"ts\":{d},\"level\":\"warn\",\"msg\":\"ws_register_failed\",\"trace_id\":\"{s}\",\"error\":\"{s}\"}}",
            .{ nowMs(), tr.trace_id[0..], @errorName(err) },
        );
        return false;
    };

    // Hello and the current upstream state are always the first two frames.
    // Any broadcast that races with registration is queued and sent after them.
    ws.writeFrame(stream, ws.opcode_text, WS_HELLO) catch {
        state.hub.removeClient(client);
        return false;
    };
    ws.writeFrame(stream, ws.opcode_text, state.hub.upstreamStateText()) catch {
        state.hub.removeClient(client);
        return false;
    };

    var last_heartbeat = nowMs();
    while (true) {
        // Drain frames enqueued by the NATS bridge (and upstream state changes).
        if (client.takePending() catch null) |frames| {
            var write_failed = false;
            for (frames) |frame| {
                if (!write_failed) {
                    ws.writeFrame(stream, frame.opcode, frame.payload) catch {
                        write_failed = true;
                    };
                }
            }
            state.hub.freeFrames(frames);
            if (write_failed) break;
        }

        const now = nowMs();
        if (now - last_heartbeat >= 15_000) {
            var hb_buf: [96]u8 = undefined;
            const hb = std.fmt.bufPrint(&hb_buf, "{{\"type\":\"heartbeat\",\"ts\":{d}}}", .{now}) catch "";
            if (hb.len > 0) {
                ws.writeFrame(stream, ws.opcode_text, hb) catch break;
            }
            last_heartbeat = now;
        }

        // Wait briefly for a control frame. Polling in 10 ms slices lets this
        // single thread also flush outbound frames promptly.
        if (!ws.socketReadable(stream, 10)) continue;

        const frame_opt = ws.readClientFrame(std.heap.page_allocator, stream) catch |err| {
            switch (err) {
                error.FrameTooLarge => {
                    const payload = [_]u8{ 0x03, 0xF1 }; // 1009 message too big
                    ws.writeFrame(stream, ws.opcode_close, &payload) catch {};
                },
                error.ProtocolError => {
                    const payload = [_]u8{ 0x03, 0xEA }; // 1002 protocol error
                    ws.writeFrame(stream, ws.opcode_close, &payload) catch {};
                },
                else => {},
            }
            break;
        };
        const frame = frame_opt orelse break;
        defer if (frame.payload.len > 0) std.heap.page_allocator.free(frame.payload);

        switch (frame.opcode) {
            ws.opcode_close => {
                ws.writeFrame(stream, ws.opcode_close, frame.payload) catch {};
                break;
            },
            ws.opcode_ping => ws.writeFrame(stream, ws.opcode_pong, frame.payload) catch break,
            else => {},
        }
    }

    state.hub.removeClient(client);
    return false;
}

/// Returns true only if the handler closed the stream itself; the WebSocket
/// session returns false and leaves closing to the caller.
fn handleConnection(state: *AppState, stream: std.net.Stream) !bool {
    var head_buf: [http.max_head_bytes]u8 = undefined;
    const maybe_head = readRequestHead(stream, &head_buf) catch |err| {
        if (err == error.HeadersTooLarge) {
            var early_arena_state = std.heap.ArenaAllocator.init(std.heap.page_allocator);
            defer early_arena_state.deinit();
            sendEarlyError(state, stream, 431, BODY_HEADERS_TOO_LARGE, early_arena_state.allocator());
        }
        return false;
    };
    const raw_head = maybe_head orelse return false;

    var arena_state = std.heap.ArenaAllocator.init(std.heap.page_allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();

    const req = http.parseHead(raw_head) catch {
        sendEarlyError(state, stream, 400, BODY_BAD_REQUEST, arena);
        return false;
    };
    const tr = trace_mod.TraceContext.fromInbound(req.header("traceparent"));
    const started_ns = std.time.nanoTimestamp();

    if (std.mem.eql(u8, req.method, "OPTIONS") and isApiPath(req.path)) {
        const resp = Response{ .status = 204, .content_type = null, .body = "", .cache = "bypass" };
        finishResponse(state, stream, &req, &tr, started_ns, resp, arena);
        return false;
    }

    if (!std.mem.eql(u8, req.method, "GET")) {
        const resp = if (std.mem.eql(u8, req.method, "OPTIONS"))
            errorResponse(404, BODY_NOT_FOUND)
        else
            Response{ .status = 405, .body = BODY_METHOD, .allow = "GET, OPTIONS" };
        finishResponse(state, stream, &req, &tr, started_ns, resp, arena);
        return false;
    }

    if (std.mem.eql(u8, req.path, "/api/v1/stream")) {
        return handleWebSocket(state, stream, &req, &tr, started_ns, arena);
    }

    const resp = routeGet(state, &req, arena) catch |err| blk: {
        state.logLine(
            "{{\"ts\":{d},\"level\":\"error\",\"msg\":\"handler_failed\",\"trace_id\":\"{s}\",\"error\":\"{s}\"}}",
            .{ nowMs(), tr.trace_id[0..], @errorName(err) },
        );
        break :blk errorResponse(500, BODY_INTERNAL);
    };
    finishResponse(state, stream, &req, &tr, started_ns, resp, arena);
    return false;
}

/// Apply SO_RCVTIMEO and SO_SNDTIMEO so blocking reads and writes on this
/// connection fail after `timeout_ms` instead of waiting forever.
fn setSocketTimeouts(stream: std.net.Stream, timeout_ms: u32) void {
    if (builtin.os.tag == .windows) {
        const ws2 = std.os.windows.ws2_32;
        const opt = std.mem.toBytes(@as(u32, timeout_ms));
        std.posix.setsockopt(stream.handle, ws2.SOL.SOCKET, ws2.SO.RCVTIMEO, &opt) catch {};
        std.posix.setsockopt(stream.handle, ws2.SOL.SOCKET, ws2.SO.SNDTIMEO, &opt) catch {};
        return;
    }
    const tv = std.posix.timeval{
        .sec = @intCast(timeout_ms / 1000),
        .usec = @intCast((timeout_ms % 1000) * 1000),
    };
    const opt = std.mem.toBytes(tv);
    std.posix.setsockopt(stream.handle, std.posix.SOL.SOCKET, std.posix.SO.RCVTIMEO, &opt) catch {};
    std.posix.setsockopt(stream.handle, std.posix.SOL.SOCKET, std.posix.SO.SNDTIMEO, &opt) catch {};
}

/// Reserve a connection slot; false when `MAX_CONNECTIONS` are already active.
fn tryAcquireConnection(counter: *std.atomic.Value(u32), max: u32) bool {
    const previous = counter.fetchAdd(1, .acq_rel);
    if (previous >= max) {
        _ = counter.fetchSub(1, .acq_rel);
        return false;
    }
    return true;
}

fn connectionThread(state: *AppState, stream: std.net.Stream) void {
    defer _ = state.active_connections.fetchSub(1, .acq_rel);
    const closed_by_handler = handleConnection(state, stream) catch |err| blk: {
        state.logLine(
            "{{\"ts\":{d},\"level\":\"error\",\"msg\":\"connection_failed\",\"error\":\"{s}\"}}",
            .{ nowMs(), @errorName(err) },
        );
        break :blk false;
    };
    if (!closed_by_handler) stream.close();
}

pub fn main() !void {
    const allocator = std.heap.page_allocator;
    const config = config_mod.Config.fromEnv(allocator) catch |err| {
        std.debug.print("[gateway] configuration error: {s}\n", .{@errorName(err)});
        return err;
    };

    const state = try allocator.create(AppState);
    state.allocator = allocator;
    state.config = config;
    state.ch = ch_mod.ClickHouse.init(
        config.clickhouse_url,
        config.clickhouse_database,
        config.clickhouse_user,
        config.clickhouse_password,
        config.clickhouse_enabled,
    );
    state.cache = cache_mod.OverviewCache.init(allocator);
    state.hub = hub_mod.Hub.init(allocator, &state.cache, config.nats_url, config.nats_enabled);
    state.probe_mutex = .{};
    state.probe_at_ms = 0;
    state.probe_up = false;
    state.log_mutex = .{};
    state.active_connections = std.atomic.Value(u32).init(0);

    state.logLine(
        "[gateway] nexus-gateway {s} starting (schema={d}, clickhouse={s}, nats={s}, cache_ttl_ms={d}, stale_after_ms={d}, otlp={s})",
        .{
            VERSION,
            SCHEMA_VERSION,
            if (config.clickhouse_enabled) "enabled" else "unconfigured",
            if (config.nats_enabled) "enabled" else "disabled",
            config.cache_ttl_ms,
            config.stale_after_ms,
            if (config.otlp_endpoint.len > 0) "configured" else "disabled",
        },
    );

    state.hub.start() catch |err| {
        state.logLine("[gateway] NATS bridge failed to start: {s}", .{@errorName(err)});
    };

    const address = std.net.Address.parseIp(config.addr, config.port) catch |err| {
        state.logLine("[gateway] invalid listen address {s}:{d}: {s}", .{ config.addr, config.port, @errorName(err) });
        return err;
    };
    var server = address.listen(.{ .reuse_address = true, .kernel_backlog = 128 }) catch |err| {
        state.logLine("[gateway] listen failed on {s}:{d}: {s}", .{ config.addr, config.port, @errorName(err) });
        return err;
    };
    defer server.deinit();

    state.logLine(
        "[gateway] listening on http://{s}:{d} (ws fallback: ws://{s}:{d}/api/v1/stream)",
        .{ config.addr, config.port, config.addr, config.port },
    );

    while (true) {
        const conn = server.accept() catch |err| {
            state.logLine("[gateway] accept error: {s}", .{@errorName(err)});
            std.Thread.sleep(2 * std.time.ns_per_ms);
            continue;
        };
        setSocketTimeouts(conn.stream, SOCKET_TIMEOUT_MS);
        if (!tryAcquireConnection(&state.active_connections, MAX_CONNECTIONS)) {
            conn.stream.writeAll(OVERLOADED_RESPONSE) catch {};
            conn.stream.close();
            continue;
        }
        const thread = std.Thread.spawn(.{ .stack_size = THREAD_STACK_BYTES }, connectionThread, .{ state, conn.stream }) catch |err| {
            state.logLine("[gateway] thread spawn failed: {s}", .{@errorName(err)});
            _ = state.active_connections.fetchSub(1, .acq_rel);
            conn.stream.close();
            continue;
        };
        thread.detach();
    }
}

test "connection limiter refuses beyond max and frees slots" {
    var counter = std.atomic.Value(u32).init(0);
    try std.testing.expect(tryAcquireConnection(&counter, 2));
    try std.testing.expect(tryAcquireConnection(&counter, 2));
    try std.testing.expect(!tryAcquireConnection(&counter, 2));
    try std.testing.expectEqual(@as(u32, 2), counter.load(.acquire));
    _ = counter.fetchSub(1, .acq_rel);
    try std.testing.expect(tryAcquireConnection(&counter, 2));
}

test "overload response declares its exact body length" {
    const sep = std.mem.indexOf(u8, OVERLOADED_RESPONSE, "\r\n\r\n").?;
    try std.testing.expectEqual(@as(usize, 20), OVERLOADED_RESPONSE.len - sep - 4);
}
