const std = @import("std");

pub const series_keys = [_][]const u8{
    "attacks.layer3.bytes.global",
    "attacks.layer7.requests.global",
    "bgp.updates.global",
    "attacks.dshield.records.global",
    "attacks.dshield.sources.global",
    "bgp.activity.as13335",
};

pub fn isAllowedSeriesKey(key: []const u8) bool {
    for (series_keys) |allowed| {
        if (std.mem.eql(u8, key, allowed)) return true;
    }
    return false;
}

pub fn parseNonNegativeInt(raw: []const u8) ?i64 {
    if (raw.len == 0) return null;
    const value = std.fmt.parseInt(i64, raw, 10) catch return null;
    if (value < 0) return null;
    return value;
}

pub fn parseLimit(raw: []const u8, max: u32) ?u32 {
    const value = std.fmt.parseInt(u32, raw, 10) catch return null;
    if (value < 1 or value > max) return null;
    return value;
}

pub fn buildSeriesSql(buf: []u8, key: []const u8, from: ?i64, to: ?i64, limit: u32) ![]const u8 {
    var stream = std.io.fixedBufferStream(buf);
    const w = stream.writer();
    // Latest-N window: take the newest `limit` points (DESC LIMIT) in the
    // subquery, then present them ascending. A plain ASC LIMIT would be
    // permanently stuck on the oldest window once the series outgrows it.
    try w.print("SELECT ts_ms, value FROM (SELECT toUnixTimestamp64Milli(ts) AS ts_ms, value, ts FROM series_points FINAL WHERE series_key = '{s}'", .{key});
    if (from) |f| try w.print(" AND ts >= fromUnixTimestamp64Milli({d})", .{f});
    if (to) |t| try w.print(" AND ts <= fromUnixTimestamp64Milli({d})", .{t});
    try w.print(" ORDER BY ts DESC LIMIT {d}) ORDER BY ts ASC FORMAT JSONEachRow", .{limit});
    return stream.getWritten();
}

pub fn buildReplaySql(buf: []u8, from: i64, to: i64, limit: u32) ![]const u8 {
    var stream = std.io.fixedBufferStream(buf);
    const w = stream.writer();
    try w.print(
        "SELECT kind, scope, payload, toUnixTimestamp64Milli(observed_at) AS observed_at_ms, " ++
            "toUnixTimestamp64Milli(fetched_at) AS fetched_at_ms FROM snapshots FINAL " ++
            "WHERE fetched_at >= fromUnixTimestamp64Milli({d}) AND fetched_at <= fromUnixTimestamp64Milli({d}) " ++
            "ORDER BY fetched_at ASC, kind ASC, scope ASC LIMIT {d} FORMAT JSONEachRow",
        .{ from, to, limit },
    );
    return stream.getWritten();
}

pub fn buildArrowSql(buf: []u8, key: []const u8) ![]const u8 {
    var stream = std.io.fixedBufferStream(buf);
    const w = stream.writer();
    try w.print(
        "SELECT series_key, kind, ts, value, unit, source, source_url, fetched_at, observed_at, schema_version " ++
            "FROM series_points FINAL WHERE series_key = '{s}' ORDER BY ts ASC FORMAT ArrowStream",
        .{key},
    );
    return stream.getWritten();
}

fn field(v: std.json.Value, key: []const u8) ?std.json.Value {
    return switch (v) {
        .object => |obj| obj.get(key),
        else => null,
    };
}

fn asString(v: ?std.json.Value) ?[]const u8 {
    const value = v orelse return null;
    return switch (value) {
        .string => |s| s,
        else => null,
    };
}

fn asInt(v: ?std.json.Value) ?i64 {
    const value = v orelse return null;
    return switch (value) {
        .integer => |i| i,
        .float => |f| @intFromFloat(f),
        .number_string => |s| std.fmt.parseInt(i64, s, 10) catch null,
        .string => |s| std.fmt.parseInt(i64, s, 10) catch null,
        else => null,
    };
}

fn writeNullableInt(w: anytype, value: ?i64) !void {
    if (value) |v| {
        try w.print("{d}", .{v});
    } else {
        try w.writeAll("null");
    }
}

fn writeNumeric(w: anytype, value: std.json.Value) !void {
    switch (value) {
        .integer => |i| try w.print("{d}", .{i}),
        .float => |f| try std.json.stringify(f, .{}, w),
        .number_string => |s| {
            _ = std.fmt.parseFloat(f64, s) catch return error.InvalidNumericValue;
            try w.writeAll(s);
        },
        else => return error.InvalidNumericValue,
    }
}

const Point = struct {
    ts: i64,
    value: std.json.Value,
};

fn parseSeriesPoints(arena: std.mem.Allocator, raw: []const u8) ![]Point {
    var points = std.ArrayList(Point).init(arena);
    var lines = std.mem.splitScalar(u8, raw, '\n');
    while (lines.next()) |line_raw| {
        const line = std.mem.trim(u8, line_raw, " \t\r");
        if (line.len == 0) continue;
        const parsed = try std.json.parseFromSliceLeaky(std.json.Value, arena, line, .{});
        if (parsed != .object) return error.InvalidSeriesRow;
        const ts = asInt(field(parsed, "ts_ms")) orelse return error.InvalidSeriesRow;
        const value = field(parsed, "value") orelse return error.InvalidSeriesRow;
        switch (value) {
            .integer, .float, .number_string => {},
            else => return error.InvalidSeriesRow,
        }
        try points.append(.{ .ts = ts, .value = value });
    }
    return points.items;
}

pub fn buildSeriesResponse(
    out_allocator: std.mem.Allocator,
    key: []const u8,
    from: ?i64,
    to: ?i64,
    raw: []const u8,
) ![]u8 {
    var arena_state = std.heap.ArenaAllocator.init(std.heap.page_allocator);
    defer arena_state.deinit();
    const points = try parseSeriesPoints(arena_state.allocator(), raw);

    var out = std.ArrayList(u8).init(out_allocator);
    errdefer out.deinit();
    const w = out.writer();
    try w.writeAll("{\"series_key\":");
    try std.json.stringify(key, .{}, w);
    try w.writeAll(",\"from\":");
    try writeNullableInt(w, from);
    try w.writeAll(",\"to\":");
    try writeNullableInt(w, to);
    try w.print(",\"count\":{d},\"points\":[", .{points.len});
    for (points, 0..) |p, i| {
        if (i != 0) try w.writeByte(',');
        try w.print("{{\"ts\":{d},\"value\":", .{p.ts});
        try writeNumeric(w, p.value);
        try w.writeByte('}');
    }
    try w.writeAll("]}");
    return out.toOwnedSlice();
}

const ReplayPoint = struct {
    kind: []const u8,
    scope: []const u8,
    observed_at: i64,
    fetched_at: i64,
    payload: std.json.Value,
};

fn parseReplayRows(arena: std.mem.Allocator, raw: []const u8) ![]ReplayPoint {
    var rows = std.ArrayList(ReplayPoint).init(arena);
    var lines = std.mem.splitScalar(u8, raw, '\n');
    while (lines.next()) |line_raw| {
        const line = std.mem.trim(u8, line_raw, " \t\r");
        if (line.len == 0) continue;
        const parsed = try std.json.parseFromSliceLeaky(std.json.Value, arena, line, .{});
        if (parsed != .object) return error.InvalidReplayRow;
        const kind = asString(field(parsed, "kind")) orelse return error.InvalidReplayRow;
        const scope = asString(field(parsed, "scope")) orelse "";
        const payload_text = asString(field(parsed, "payload")) orelse return error.InvalidReplayRow;
        const payload = try std.json.parseFromSliceLeaky(std.json.Value, arena, payload_text, .{});
        const observed_at = asInt(field(parsed, "observed_at_ms")) orelse return error.InvalidReplayRow;
        const fetched_at = asInt(field(parsed, "fetched_at_ms")) orelse return error.InvalidReplayRow;
        try rows.append(.{
            .kind = kind,
            .scope = scope,
            .observed_at = observed_at,
            .fetched_at = fetched_at,
            .payload = payload,
        });
    }
    return rows.items;
}

pub fn buildReplayResponse(
    out_allocator: std.mem.Allocator,
    from: i64,
    to: i64,
    raw: []const u8,
) ![]u8 {
    var arena_state = std.heap.ArenaAllocator.init(std.heap.page_allocator);
    defer arena_state.deinit();
    const rows = try parseReplayRows(arena_state.allocator(), raw);

    var out = std.ArrayList(u8).init(out_allocator);
    errdefer out.deinit();
    const w = out.writer();
    try w.print("{{\"from\":{d},\"to\":{d},\"count\":{d},\"rows\":[", .{ from, to, rows.len });
    for (rows, 0..) |row, i| {
        if (i != 0) try w.writeByte(',');
        try w.writeAll("{\"kind\":");
        try std.json.stringify(row.kind, .{}, w);
        try w.writeAll(",\"scope\":");
        try std.json.stringify(row.scope, .{}, w);
        try w.print(",\"observed_at\":{d},\"fetched_at\":{d},\"payload\":", .{ row.observed_at, row.fetched_at });
        try std.json.stringify(row.payload, .{}, w);
        try w.writeByte('}');
    }
    try w.writeAll("]}");
    return out.toOwnedSlice();
}

test "series allowlist rejects unknown and injected keys" {
    try std.testing.expect(isAllowedSeriesKey("attacks.layer3.bytes.global"));
    try std.testing.expect(isAllowedSeriesKey("attacks.layer7.requests.global"));
    try std.testing.expect(isAllowedSeriesKey("bgp.updates.global"));
    try std.testing.expect(isAllowedSeriesKey("attacks.dshield.records.global"));
    try std.testing.expect(isAllowedSeriesKey("attacks.dshield.sources.global"));
    try std.testing.expect(isAllowedSeriesKey("bgp.activity.as13335"));
    try std.testing.expect(!isAllowedSeriesKey(""));
    try std.testing.expect(!isAllowedSeriesKey("attacks.layer3.bytes.global' OR 1=1 --"));
    try std.testing.expect(!isAllowedSeriesKey("attacks.layer3.bytes.global/"));
}

test "parameter parsers validate integer ranges" {
    try std.testing.expectEqual(@as(?i64, 0), parseNonNegativeInt("0"));
    try std.testing.expectEqual(@as(?i64, 1765943600000), parseNonNegativeInt("1765943600000"));
    try std.testing.expect(parseNonNegativeInt("-1") == null);
    try std.testing.expect(parseNonNegativeInt("abc") == null);
    try std.testing.expect(parseNonNegativeInt("") == null);

    try std.testing.expectEqual(@as(?u32, 1), parseLimit("1", 20000));
    try std.testing.expectEqual(@as(?u32, 20000), parseLimit("20000", 20000));
    try std.testing.expect(parseLimit("0", 20000) == null);
    try std.testing.expect(parseLimit("20001", 20000) == null);
    try std.testing.expect(parseLimit("-3", 20000) == null);
}

test "series and replay SQL contain validated fragments only" {
    var buf: [1024]u8 = undefined;
    const sql = try buildSeriesSql(&buf, "attacks.layer7.requests.global", 1000, 2000, 500);
    try std.testing.expect(std.mem.indexOf(u8, sql, "WHERE series_key = 'attacks.layer7.requests.global'") != null);
    try std.testing.expect(std.mem.indexOf(u8, sql, "ts >= fromUnixTimestamp64Milli(1000)") != null);
    try std.testing.expect(std.mem.indexOf(u8, sql, "ts <= fromUnixTimestamp64Milli(2000)") != null);
    try std.testing.expect(std.mem.indexOf(u8, sql, "ORDER BY ts DESC LIMIT 500) ORDER BY ts ASC FORMAT JSONEachRow") != null);

    var replay_buf: [1024]u8 = undefined;
    const replay_sql = try buildReplaySql(&replay_buf, 1000, 2000, 200);
    try std.testing.expect(std.mem.indexOf(u8, replay_sql, "WHERE fetched_at >= fromUnixTimestamp64Milli(1000)") != null);
    try std.testing.expect(std.mem.indexOf(u8, replay_sql, "LIMIT 200 FORMAT JSONEachRow") != null);

    var arrow_buf: [1024]u8 = undefined;
    const arrow_sql = try buildArrowSql(&arrow_buf, "bgp.updates.global");
    try std.testing.expect(std.mem.indexOf(u8, arrow_sql, "WHERE series_key = 'bgp.updates.global'") != null);
    try std.testing.expect(std.mem.indexOf(u8, arrow_sql, "FORMAT ArrowStream") != null);
}

test "series response preserves points and null range" {
    const raw =
        "{\"ts_ms\":\"1765940000000\",\"value\":12.5}\n" ++
        "{\"ts_ms\":1765943600000,\"value\":42}\n";
    const body = try buildSeriesResponse(std.testing.allocator, "bgp.updates.global", null, null, raw);
    defer std.testing.allocator.free(body);

    var parsed = try std.json.parseFromSlice(std.json.Value, std.testing.allocator, body, .{});
    defer parsed.deinit();
    const root = parsed.value.object;
    try std.testing.expectEqualStrings("bgp.updates.global", root.get("series_key").?.string);
    try std.testing.expect(root.get("from").? == .null);
    try std.testing.expect(root.get("to").? == .null);
    try std.testing.expectEqual(@as(i64, 2), root.get("count").?.integer);
    const p0 = root.get("points").?.array.items[0].object;
    try std.testing.expectEqual(@as(i64, 1765940000000), p0.get("ts").?.integer);
    try std.testing.expectEqual(@as(f64, 12.5), p0.get("value").?.float);
}

test "replay response embeds parsed payload values" {
    const anomaly_payload = "{\"id\":\"a1\",\"series_key\":\"bgp.updates.global\",\"modified_z\":6.2}";
    const series_payload = "{\"series_key\":\"bgp.updates.global\",\"points\":[]}";
    var raw = std.ArrayList(u8).init(std.testing.allocator);
    defer raw.deinit();
    const w = raw.writer();
    try w.print("{{\"kind\":\"series\",\"scope\":\"bgp.updates.global\",\"payload\":", .{});
    try std.json.stringify(series_payload, .{}, w);
    try w.writeAll(",\"observed_at_ms\":1000,\"fetched_at_ms\":1100}\n");
    try w.print("{{\"kind\":\"anomalies\",\"scope\":\"bgp.updates.global:1000\",\"payload\":", .{});
    try std.json.stringify(anomaly_payload, .{}, w);
    try w.writeAll(",\"observed_at_ms\":1000,\"fetched_at_ms\":1200}\n");

    const body = try buildReplayResponse(std.testing.allocator, 900, 1300, raw.items);
    defer std.testing.allocator.free(body);
    var parsed = try std.json.parseFromSlice(std.json.Value, std.testing.allocator, body, .{});
    defer parsed.deinit();
    const root = parsed.value.object;
    try std.testing.expectEqual(@as(i64, 2), root.get("count").?.integer);
    const rows = root.get("rows").?.array.items;
    try std.testing.expect(rows[0].object.get("payload").? == .object);
    try std.testing.expectEqualStrings("bgp.updates.global", rows[0].object.get("payload").?.object.get("series_key").?.string);
    try std.testing.expectEqualStrings("a1", rows[1].object.get("payload").?.object.get("id").?.string);
}

test "malformed upstream rows are rejected instead of guessed" {
    try std.testing.expectError(error.SyntaxError, buildSeriesResponse(std.testing.allocator, "bgp.updates.global", null, null, "not json\n"));
    try std.testing.expectError(error.InvalidSeriesRow, buildSeriesResponse(std.testing.allocator, "bgp.updates.global", null, null, "{\"ts_ms\":1,\"value\":true}\n"));
}
