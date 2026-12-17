const std = @import("std");
const ch_mod = @import("clickhouse.zig");

pub const notice = "Live aggregate public threat telemetry. Not individually observed attacks.";
pub const schema_version: u32 = 1;

pub const non_anomaly_sql =
    "SELECT kind, scope, payload, source, source_url, " ++
    "toUnixTimestamp64Milli(fetched_at) AS fetched_at_ms, toUnixTimestamp64Milli(observed_at) AS observed_at_ms " ++
    "FROM snapshots FINAL WHERE kind != 'anomalies' " ++
    "ORDER BY kind, scope, fetched_at DESC LIMIT 1 BY kind, scope FORMAT JSONEachRow";

pub const anomaly_sql =
    "SELECT kind, scope, payload, source, source_url, " ++
    "toUnixTimestamp64Milli(fetched_at) AS fetched_at_ms, toUnixTimestamp64Milli(observed_at) AS observed_at_ms " ++
    "FROM snapshots FINAL WHERE kind = 'anomalies' " ++
    "ORDER BY fetched_at DESC LIMIT 32 FORMAT JSONEachRow";

const max_ch_query_bytes: usize = 8 * 1024 * 1024;

const Row = struct {
    kind: []const u8,
    scope: []const u8,
    source: []const u8,
    source_url: []const u8,
    fetched_at: i64,
    observed_at: i64,
    payload: std.json.Value,
};

const Provenance = struct {
    kind: []const u8,
    series_key: []const u8,
    source: []const u8,
    source_url: []const u8,
    fetched_at: i64,
    observed_at: i64,
    confidence: i64,
    age_ms: i64,
    stale: bool,
};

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

fn asInt(v: std.json.Value) ?i64 {
    return switch (v) {
        .integer => |i| i,
        .float => |f| @intFromFloat(f),
        .number_string => |s| std.fmt.parseInt(i64, s, 10) catch null,
        .string => |s| std.fmt.parseInt(i64, s, 10) catch null,
        else => null,
    };
}

fn parseRows(arena: std.mem.Allocator, raw: []const u8, out: *std.ArrayList(Row)) !void {
    var lines = std.mem.splitScalar(u8, raw, '\n');
    while (lines.next()) |line_raw| {
        const line = std.mem.trim(u8, line_raw, " \t\r");
        if (line.len == 0) continue;

        const parsed = try std.json.parseFromSliceLeaky(std.json.Value, arena, line, .{});
        if (parsed != .object) return error.InvalidSnapshotRow;

        const kind = asString(field(parsed, "kind")) orelse return error.InvalidSnapshotRow;
        const scope = asString(field(parsed, "scope")) orelse "";
        const source = asString(field(parsed, "source")) orelse "";
        const source_url = asString(field(parsed, "source_url")) orelse "";
        const fetched_at = asInt(field(parsed, "fetched_at_ms") orelse return error.InvalidSnapshotRow) orelse return error.InvalidSnapshotRow;
        const observed_at = asInt(field(parsed, "observed_at_ms") orelse return error.InvalidSnapshotRow) orelse return error.InvalidSnapshotRow;

        const payload_text = asString(field(parsed, "payload")) orelse return error.InvalidSnapshotRow;
        const payload_value = try std.json.parseFromSliceLeaky(std.json.Value, arena, payload_text, .{});

        try out.append(.{
            .kind = kind,
            .scope = scope,
            .source = source,
            .source_url = source_url,
            .fetched_at = fetched_at,
            .observed_at = observed_at,
            .payload = payload_value,
        });
    }
}

fn hasProvenance(items: []const Provenance, kind: []const u8, series_key: []const u8) bool {
    for (items) |p| {
        if (std.mem.eql(u8, p.kind, kind) and std.mem.eql(u8, p.series_key, series_key)) return true;
    }
    return false;
}

fn appendArrayItems(target: *std.ArrayList(std.json.Value), payload: std.json.Value) !bool {
    if (payload != .array) return false;
    for (payload.array.items) |item| try target.append(item);
    return true;
}

fn writeValues(w: anytype, values: []const std.json.Value) !void {
    for (values, 0..) |value, i| {
        if (i != 0) try w.writeByte(',');
        try std.json.stringify(value, .{}, w);
    }
}

fn writeNullableInt(w: anytype, value: ?i64) !void {
    if (value) |v| {
        try w.print("{d}", .{v});
    } else {
        try w.writeAll("null");
    }
}

fn writeProvenance(w: anytype, prov: Provenance) !void {
    try w.writeAll("{\"kind\":");
    try std.json.stringify(prov.kind, .{}, w);
    try w.writeAll(",\"series_key\":");
    try std.json.stringify(prov.series_key, .{}, w);
    try w.writeAll(",\"source\":");
    try std.json.stringify(prov.source, .{}, w);
    try w.writeAll(",\"source_url\":");
    try std.json.stringify(prov.source_url, .{}, w);
    try w.print(",\"fetched_at\":{d},\"observed_at\":{d},\"confidence\":{d},\"age_ms\":{d},\"stale\":{s}}}", .{
        prov.fetched_at,
        prov.observed_at,
        prov.confidence,
        prov.age_ms,
        if (prov.stale) "true" else "false",
    });
}

fn buildFromRaw(
    arena: std.mem.Allocator,
    out_allocator: std.mem.Allocator,
    raw_non_anomaly: []const u8,
    raw_anomalies: []const u8,
    now_ms: i64,
    stale_after_ms: i64,
) ![]u8 {
    var rows = std.ArrayList(Row).init(arena);
    var anomaly_rows = std.ArrayList(Row).init(arena);
    try parseRows(arena, raw_non_anomaly, &rows);
    try parseRows(arena, raw_anomalies, &anomaly_rows);

    var series = std.ArrayList(std.json.Value).init(arena);
    var geo = std.ArrayList(std.json.Value).init(arena);
    var flows = std.ArrayList(std.json.Value).init(arena);
    var outages = std.ArrayList(std.json.Value).init(arena);
    var bgp_events = std.ArrayList(std.json.Value).init(arena);
    var anomalies = std.ArrayList(std.json.Value).init(arena);
    var anomaly_ids = std.ArrayList([]const u8).init(arena);
    var provenance = std.ArrayList(Provenance).init(arena);

    var any_snapshot = false;
    var max_fetched: ?i64 = null;
    var max_observed: ?i64 = null;

    for (rows.items) |row| {
        var provenance_kind: []const u8 = row.kind;
        var prov_series_key: []const u8 = "";
        var prov_source = row.source;
        var prov_url = row.source_url;
        var prov_fetched = row.fetched_at;
        var prov_observed = row.observed_at;
        var prov_confidence: i64 = 0;

        if (std.mem.eql(u8, row.kind, "series")) {
            if (row.payload != .object) return error.InvalidSeriesPayload;
            try series.append(row.payload);
            provenance_kind = "series";
            prov_series_key = asString(field(row.payload, "series_key")) orelse row.scope;
            if (asString(field(row.payload, "source"))) |s| prov_source = s;
            if (asString(field(row.payload, "source_url"))) |s| prov_url = s;
            if (field(row.payload, "fetched_at")) |v| {
                // Only override when the field exists; fall back to row metadata.
                prov_fetched = asInt(v) orelse row.fetched_at;
            }
            if (field(row.payload, "observed_at")) |v| {
                prov_observed = asInt(v) orelse row.observed_at;
            }
            if (field(row.payload, "confidence")) |v| {
                prov_confidence = asInt(v) orelse 0;
            }
        } else if (std.mem.eql(u8, row.kind, "geo")) {
            if (!try appendArrayItems(&geo, row.payload)) return error.InvalidGeoPayload;
            prov_series_key = "geo.global";
        } else if (std.mem.eql(u8, row.kind, "flows")) {
            if (!try appendArrayItems(&flows, row.payload)) return error.InvalidFlowsPayload;
            prov_series_key = "flows.global";
        } else if (std.mem.eql(u8, row.kind, "outages")) {
            if (!try appendArrayItems(&outages, row.payload)) return error.InvalidOutagesPayload;
            prov_series_key = "outages.global";
        } else if (std.mem.eql(u8, row.kind, "bgp_events")) {
            if (!try appendArrayItems(&bgp_events, row.payload)) return error.InvalidBgpEventsPayload;
            prov_series_key = "bgp_events.global";
        } else {
            // Unknown snapshot kinds are ignored rather than exposed blindly.
            continue;
        }
        any_snapshot = true;
        max_fetched = if (max_fetched) |m| @max(m, prov_fetched) else prov_fetched;
        max_observed = if (max_observed) |m| @max(m, prov_observed) else prov_observed;

        if (!hasProvenance(provenance.items, provenance_kind, prov_series_key)) {
            const age = if (now_ms > prov_fetched) now_ms - prov_fetched else 0;
            try provenance.append(.{
                .kind = provenance_kind,
                .series_key = prov_series_key,
                .source = prov_source,
                .source_url = prov_url,
                .fetched_at = prov_fetched,
                .observed_at = prov_observed,
                .confidence = prov_confidence,
                .age_ms = age,
                .stale = age > stale_after_ms,
            });
        }
    }

    // Anomalies: newest first from ClickHouse, dedupe by anomaly id, keep 32.
    var anomalies_added = false;
    for (anomaly_rows.items) |row| {
        if (!std.mem.eql(u8, row.kind, "anomalies")) continue;
        if (row.payload != .object) return error.InvalidAnomalyPayload;
        if (asString(field(row.payload, "id"))) |aid| {
            var duplicate = false;
            for (anomaly_ids.items) |seen| {
                if (std.mem.eql(u8, seen, aid)) {
                    duplicate = true;
                    break;
                }
            }
            if (duplicate) continue;
            if (anomalies.items.len >= 32) continue;
            try anomaly_ids.append(aid);
        } else if (anomalies.items.len >= 32) {
            continue;
        }
        try anomalies.append(row.payload);

        if (!anomalies_added) {
            any_snapshot = true;
            max_fetched = if (max_fetched) |m| @max(m, row.fetched_at) else row.fetched_at;
            max_observed = if (max_observed) |m| @max(m, row.observed_at) else row.observed_at;
            const age = if (now_ms > row.fetched_at) now_ms - row.fetched_at else 0;
            if (!hasProvenance(provenance.items, "anomalies", "anomalies")) {
                try provenance.append(.{
                    .kind = "anomalies",
                    .series_key = "anomalies",
                    .source = row.source,
                    .source_url = row.source_url,
                    .fetched_at = row.fetched_at,
                    .observed_at = row.observed_at,
                    .confidence = 0,
                    .age_ms = age,
                    .stale = age > stale_after_ms,
                });
            }
            anomalies_added = true;
        }
    }

    const state: []const u8 = if (!any_snapshot)
        "empty"
    else if (max_fetched != null and (now_ms - max_fetched.?) > stale_after_ms)
        "stale"
    else
        "live";

    var out = std.ArrayList(u8).init(out_allocator);
    errdefer out.deinit();
    const w = out.writer();

    try w.print("{{\"generated_at\":{d},\"data_state\":\"{s}\",\"notice\":", .{ now_ms, state });
    try std.json.stringify(notice, .{}, w);
    try w.writeAll(",\"feed\":{\"last_fetched_at\":");
    try writeNullableInt(w, max_fetched);
    try w.writeAll(",\"latest_observation_at\":");
    try writeNullableInt(w, max_observed);
    try w.print(",\"schema_version\":{d},\"source\":\"public_live_feeds\",\"stale_after_ms\":{d}}},\"series\":[", .{
        schema_version,
        stale_after_ms,
    });
    try writeValues(w, series.items);
    try w.writeAll("],\"geo\":[");
    try writeValues(w, geo.items);
    try w.writeAll("],\"flows\":[");
    try writeValues(w, flows.items);
    try w.writeAll("],\"outages\":[");
    try writeValues(w, outages.items);
    try w.writeAll("],\"bgp_events\":[");
    try writeValues(w, bgp_events.items);
    try w.writeAll("],\"anomalies\":[");
    try writeValues(w, anomalies.items);
    try w.writeAll("],\"provenance\":[");
    for (provenance.items, 0..) |p, i| {
        if (i != 0) try w.writeByte(',');
        try writeProvenance(w, p);
    }
    try w.writeAll("]}");

    return out.toOwnedSlice();
}

pub fn buildUnavailable(allocator: std.mem.Allocator, now_ms: i64, stale_after_ms: i64) ![]u8 {
    var out = std.ArrayList(u8).init(allocator);
    errdefer out.deinit();
    const w = out.writer();
    try w.print("{{\"generated_at\":{d},\"data_state\":\"unavailable\",\"notice\":", .{now_ms});
    try std.json.stringify(notice, .{}, w);
    try w.print(
        ",\"feed\":{{\"last_fetched_at\":null,\"latest_observation_at\":null,\"schema_version\":{d}," ++
            "\"source\":\"public_live_feeds\",\"stale_after_ms\":{d}}},\"series\":[],\"geo\":[],\"flows\":[]," ++
            "\"outages\":[],\"bgp_events\":[],\"anomalies\":[],\"provenance\":[]}}",
        .{ schema_version, stale_after_ms },
    );
    return out.toOwnedSlice();
}

pub fn buildEmpty(allocator: std.mem.Allocator, now_ms: i64, stale_after_ms: i64) ![]u8 {
    var out = std.ArrayList(u8).init(allocator);
    errdefer out.deinit();
    const w = out.writer();
    try w.print("{{\"generated_at\":{d},\"data_state\":\"empty\",\"notice\":", .{now_ms});
    try std.json.stringify(notice, .{}, w);
    try w.print(
        ",\"feed\":{{\"last_fetched_at\":null,\"latest_observation_at\":null,\"schema_version\":{d}," ++
            "\"source\":\"public_live_feeds\",\"stale_after_ms\":{d}}},\"series\":[],\"geo\":[],\"flows\":[]," ++
            "\"outages\":[],\"bgp_events\":[],\"anomalies\":[],\"provenance\":[]}}",
        .{ schema_version, stale_after_ms },
    );
    return out.toOwnedSlice();
}

/// Build the overview JSON. ClickHouse failures, invalid payloads and an
/// unconfigured backend produce an explicit `unavailable` document with HTTP
/// 200; the UI can then show a no-feed state without guessing.
pub fn build(
    allocator: std.mem.Allocator,
    ch: *const ch_mod.ClickHouse,
    now_ms: i64,
    stale_after_ms: i64,
) ![]u8 {
    if (!ch.enabled) return buildUnavailable(allocator, now_ms, stale_after_ms);

    var arena_state = std.heap.ArenaAllocator.init(std.heap.page_allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();

    const raw_non_anomaly = ch.query(arena, non_anomaly_sql, max_ch_query_bytes) catch
        return buildUnavailable(allocator, now_ms, stale_after_ms);
    const raw_anomalies = ch.query(arena, anomaly_sql, max_ch_query_bytes) catch
        return buildUnavailable(allocator, now_ms, stale_after_ms);

    return buildFromRaw(arena, allocator, raw_non_anomaly, raw_anomalies, now_ms, stale_after_ms) catch
        buildUnavailable(allocator, now_ms, stale_after_ms);
}

test "unavailable overview has explicit state and empty arrays" {
    const ch = ch_mod.ClickHouse.init("http://127.0.0.1:1", "nexus", "", "", false);
    const body = try build(std.testing.allocator, &ch, 2000, 5000);
    defer std.testing.allocator.free(body);
    try std.testing.expect(std.mem.indexOf(u8, body, "\"data_state\":\"unavailable\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, body, "\"series\":[]") != null);
    try std.testing.expect(std.mem.indexOf(u8, body, "\"last_fetched_at\":null") != null);
    // Must be valid JSON.
    var parsed = try std.json.parseFromSlice(std.json.Value, std.testing.allocator, body, .{});
    defer parsed.deinit();
    try std.testing.expectEqualStrings("unavailable", parsed.value.object.get("data_state").?.string);
}

test "overview assembles series, arrays, anomalies and provenance" {
    var arena_state = std.heap.ArenaAllocator.init(std.heap.page_allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();

    const series_payload =
        "{\"series_key\":\"attacks.layer7.requests.global\",\"kind\":\"attack_l7\",\"label\":\"L7\",\"unit\":\"requests\"," ++
        "\"points\":[{\"ts\":900,\"value\":10}],\"observed_at\":900,\"fetched_at\":1900,\"source\":\"cloudflare_radar\"," ++
        "\"source_url\":\"https://api.cloudflare.com/client/v4/radar/attacks/layer7/timeseries\",\"confidence\":5}";
    const geo_payload = "[{\"cc\":\"US\",\"name\":\"United States\",\"layer\":\"L7\",\"direction\":\"origin\",\"value\":10.5,\"unit\":\"%\",\"lat\":39.5,\"lon\":-97.4,\"h3_r2\":\"82\",\"h3_r3\":\"83\",\"h3_r4\":\"84\"}," ++
        "{\"cc\":\"FR\",\"name\":\"France\",\"layer\":\"L7\",\"direction\":\"target\",\"value\":4.2,\"unit\":\"%\",\"lat\":46.6,\"lon\":1.7,\"h3_r2\":\"82\",\"h3_r3\":\"83\",\"h3_r4\":\"84\"}]";
    const flows_payload = "[{\"layer\":\"L7\",\"origin_cc\":\"US\",\"origin_name\":\"United States\",\"target_cc\":\"FR\",\"target_name\":\"France\",\"value\":4.3,\"unit\":\"%\",\"origin_lat\":39.5,\"origin_lon\":-97.4,\"target_lat\":46.6,\"target_lon\":1.7}]";
    const anomaly_payload =
        "{\"id\":\"abc123\",\"series_key\":\"attacks.layer7.requests.global\",\"ts\":900,\"observed\":1200.0,\"baseline_median\":800.0," ++
        "\"baseline_mad\":50.0,\"modified_z\":8.0,\"delta_pct\":50.0,\"severity\":\"critical\",\"direction\":\"above\"," ++
        "\"method\":\"modified_z_score_mad\",\"window_size\":24,\"detected_at\":1950}";

    var raw1 = std.ArrayList(u8).init(arena);
    const w1 = raw1.writer();
    try w1.print("{{\"kind\":\"series\",\"scope\":\"attacks.layer7.requests.global\",\"payload\":", .{});
    try std.json.stringify(series_payload, .{}, w1);
    try w1.writeAll(",\"source\":\"cloudflare_radar\",\"source_url\":\"api\",\"fetched_at_ms\":1900,\"observed_at_ms\":900}\n");
    try w1.print("{{\"kind\":\"geo\",\"scope\":\"global\",\"payload\":", .{});
    try std.json.stringify(geo_payload, .{}, w1);
    try w1.writeAll(",\"source\":\"cloudflare_radar\",\"source_url\":\"geo-api\",\"fetched_at_ms\":1850,\"observed_at_ms\":1850}\n");
    try w1.print("{{\"kind\":\"flows\",\"scope\":\"global\",\"payload\":", .{});
    try std.json.stringify(flows_payload, .{}, w1);
    try w1.writeAll(",\"source\":\"cloudflare_radar\",\"source_url\":\"flows-api\",\"fetched_at_ms\":1850,\"observed_at_ms\":1850}\n");

    var raw2 = std.ArrayList(u8).init(arena);
    const w2 = raw2.writer();
    try w2.print("{{\"kind\":\"anomalies\",\"scope\":\"attacks.layer7.requests.global:900\",\"payload\":", .{});
    try std.json.stringify(anomaly_payload, .{}, w2);
    try w2.writeAll(",\"source\":\"nexus_processor\",\"source_url\":\"\",\"fetched_at_ms\":1950,\"observed_at_ms\":900}\n");

    const body = try buildFromRaw(arena, std.testing.allocator, raw1.items, raw2.items, 2000, 5000);
    defer std.testing.allocator.free(body);

    var parsed = try std.json.parseFromSlice(std.json.Value, std.testing.allocator, body, .{});
    defer parsed.deinit();
    const root = parsed.value.object;

    try std.testing.expectEqualStrings("live", root.get("data_state").?.string);
    try std.testing.expectEqual(@as(usize, 1), root.get("series").?.array.items.len);
    try std.testing.expectEqual(@as(usize, 2), root.get("geo").?.array.items.len);
    try std.testing.expectEqual(@as(usize, 1), root.get("flows").?.array.items.len);
    try std.testing.expectEqual(@as(usize, 0), root.get("outages").?.array.items.len);
    try std.testing.expectEqual(@as(usize, 1), root.get("anomalies").?.array.items.len);
    try std.testing.expectEqual(@as(usize, 4), root.get("provenance").?.array.items.len);

    const feed = root.get("feed").?.object;
    try std.testing.expectEqual(@as(i64, 1950), feed.get("last_fetched_at").?.integer);
    try std.testing.expectEqual(@as(i64, 1850), feed.get("latest_observation_at").?.integer);

    const prov0 = root.get("provenance").?.array.items[0].object;
    try std.testing.expectEqualStrings("series", prov0.get("kind").?.string);
    try std.testing.expectEqualStrings("attacks.layer7.requests.global", prov0.get("series_key").?.string);
    try std.testing.expectEqual(@as(i64, 5), prov0.get("confidence").?.integer);
    try std.testing.expectEqual(@as(i64, 100), prov0.get("age_ms").?.integer);
    try std.testing.expect(!prov0.get("stale").?.bool);

    // Rebuilding with a later clock makes the same snapshots stale.
    const stale_body = try buildFromRaw(arena, std.testing.allocator, raw1.items, raw2.items, 9000, 5000);
    defer std.testing.allocator.free(stale_body);
    var stale_parsed = try std.json.parseFromSlice(std.json.Value, std.testing.allocator, stale_body, .{});
    defer stale_parsed.deinit();
    try std.testing.expectEqualStrings("stale", stale_parsed.value.object.get("data_state").?.string);
    try std.testing.expect(stale_parsed.value.object.get("provenance").?.array.items[0].object.get("stale").?.bool);
}

test "empty snapshot set yields empty state" {
    var arena_state = std.heap.ArenaAllocator.init(std.heap.page_allocator);
    defer arena_state.deinit();
    const body = try buildFromRaw(arena_state.allocator(), std.testing.allocator, "", "", 2000, 5000);
    defer std.testing.allocator.free(body);
    var parsed = try std.json.parseFromSlice(std.json.Value, std.testing.allocator, body, .{});
    defer parsed.deinit();
    const root = parsed.value.object;
    try std.testing.expectEqualStrings("empty", root.get("data_state").?.string);
    try std.testing.expect(root.get("feed").?.object.get("last_fetched_at").? == .null);
    try std.testing.expectEqual(@as(usize, 0), root.get("provenance").?.array.items.len);
}

test "invalid payloads degrade to unavailable" {
    var arena_state = std.heap.ArenaAllocator.init(std.heap.page_allocator);
    defer arena_state.deinit();
    const raw1 = "{\"kind\":\"series\",\"scope\":\"x\",\"payload\":\"not-json\",\"source\":\"s\",\"source_url\":\"u\",\"fetched_at_ms\":1,\"observed_at_ms\":1}\n";
    try std.testing.expectError(error.SyntaxError, buildFromRaw(arena_state.allocator(), std.testing.allocator, raw1, "", 2000, 5000));
}
