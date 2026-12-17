const std = @import("std");

pub const Config = struct {
    addr: []u8,
    port: u16,
    clickhouse_url: []u8,
    clickhouse_enabled: bool,
    clickhouse_user: []u8,
    clickhouse_password: []u8,
    clickhouse_database: []u8,
    nats_url: []u8,
    nats_enabled: bool,
    cache_ttl_ms: i64,
    stale_after_ms: i64,
    otlp_endpoint: []u8,

    pub fn fromEnv(allocator: std.mem.Allocator) !Config {
        const addr = try envTrimmed(allocator, "NEXUS_GATEWAY_ADDR", "127.0.0.1");
        errdefer allocator.free(addr);

        const port = try envInt(u16, allocator, "NEXUS_GATEWAY_PORT", 8080);
        const ch_url = try envUrl(allocator, "NEXUS_GATEWAY_CLICKHOUSE_URL", "http://127.0.0.1:8123");
        errdefer allocator.free(ch_url.value);
        const ch_user = try envTrimmed(allocator, "NEXUS_GATEWAY_CLICKHOUSE_USER", "default");
        errdefer allocator.free(ch_user);
        const ch_password = try envRaw(allocator, "NEXUS_GATEWAY_CLICKHOUSE_PASSWORD", "");
        errdefer allocator.free(ch_password);
        const ch_db = try envTrimmed(allocator, "NEXUS_GATEWAY_DATABASE", "nexus");
        errdefer allocator.free(ch_db);
        if (!isIdentifier(ch_db)) return error.InvalidDatabaseName;

        const nats = try envUrl(allocator, "NEXUS_GATEWAY_NATS_URL", "nats://127.0.0.1:4222");
        errdefer allocator.free(nats.value);

        const cache_ttl_ms = try envInt(i64, allocator, "NEXUS_GATEWAY_CACHE_TTL_MS", 1000);
        if (cache_ttl_ms < 0) return error.InvalidCacheTtl;
        const stale_after_ms = try envInt(i64, allocator, "NEXUS_GATEWAY_STALE_AFTER_MS", 3_600_000);
        if (stale_after_ms <= 0) return error.InvalidStaleAfter;
        const otlp_endpoint = try envTrimmed(allocator, "NEXUS_GATEWAY_OTLP_ENDPOINT", "");
        errdefer allocator.free(otlp_endpoint);

        return .{
            .addr = addr,
            .port = port,
            .clickhouse_url = ch_url.value,
            .clickhouse_enabled = ch_url.enabled,
            .clickhouse_user = ch_user,
            .clickhouse_password = ch_password,
            .clickhouse_database = ch_db,
            .nats_url = nats.value,
            .nats_enabled = nats.enabled,
            .cache_ttl_ms = cache_ttl_ms,
            .stale_after_ms = stale_after_ms,
            .otlp_endpoint = otlp_endpoint,
        };
    }

    pub fn deinit(self: *Config, allocator: std.mem.Allocator) void {
        allocator.free(self.addr);
        allocator.free(self.clickhouse_url);
        allocator.free(self.clickhouse_user);
        allocator.free(self.clickhouse_password);
        allocator.free(self.clickhouse_database);
        allocator.free(self.nats_url);
        allocator.free(self.otlp_endpoint);
        self.* = undefined;
    }
};

const EnvUrl = struct {
    value: []u8,
    enabled: bool,
};

fn envRaw(allocator: std.mem.Allocator, name: []const u8, default: []const u8) ![]u8 {
    return std.process.getEnvVarOwned(allocator, name) catch |err| switch (err) {
        error.EnvironmentVariableNotFound => allocator.dupe(u8, default),
        else => return err,
    };
}

fn envTrimmed(allocator: std.mem.Allocator, name: []const u8, default: []const u8) ![]u8 {
    const raw = try envRaw(allocator, name, default);
    const trimmed = std.mem.trim(u8, raw, " \t\r\n");
    if (trimmed.len == raw.len) return raw;
    defer allocator.free(raw);
    return allocator.dupe(u8, trimmed);
}

fn envUrl(allocator: std.mem.Allocator, name: []const u8, default: []const u8) !EnvUrl {
    const raw = std.process.getEnvVarOwned(allocator, name) catch |err| switch (err) {
        error.EnvironmentVariableNotFound => return .{ .value = try allocator.dupe(u8, default), .enabled = true },
        else => return err,
    };
    const trimmed = std.mem.trim(u8, raw, " \t\r\n");
    if (trimmed.len == 0) {
        allocator.free(raw);
        return .{ .value = try allocator.dupe(u8, ""), .enabled = false };
    }
    if (trimmed.len == raw.len and trimmed.ptr == raw.ptr) {
        return .{ .value = raw, .enabled = true };
    }
    defer allocator.free(raw);
    return .{ .value = try allocator.dupe(u8, trimmed), .enabled = true };
}

fn envInt(comptime T: type, allocator: std.mem.Allocator, name: []const u8, default: T) !T {
    const raw = try envRaw(allocator, name, "");
    defer allocator.free(raw);
    const trimmed = std.mem.trim(u8, raw, " \t\r\n");
    if (trimmed.len == 0) return default;
    return std.fmt.parseInt(T, trimmed, 10) catch error.InvalidEnvironmentInteger;
}

pub fn isIdentifier(s: []const u8) bool {
    if (s.len == 0) return false;
    if (!(std.ascii.isAlphabetic(s[0]) or s[0] == '_')) return false;
    for (s[1..]) |c| {
        if (!(std.ascii.isAlphanumeric(c) or c == '_')) return false;
    }
    return true;
}

test "isIdentifier accepts only safe SQL identifiers" {
    try std.testing.expect(isIdentifier("nexus"));
    try std.testing.expect(isIdentifier("_nexus_2"));
    try std.testing.expect(!isIdentifier(""));
    try std.testing.expect(!isIdentifier("2nexus"));
    try std.testing.expect(!isIdentifier("nexus; DROP TABLE snapshots"));
    try std.testing.expect(!isIdentifier("nexus-archive"));
}
