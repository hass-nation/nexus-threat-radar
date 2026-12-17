const std = @import("std");

/// Minimal read-only ClickHouse client over the HTTP interface. All queries are
/// constants or built by the gateway from allowlisted values.
pub const ClickHouse = struct {
    base_url: []const u8,
    database: []const u8,
    user: []const u8,
    password: []const u8,
    enabled: bool,

    pub fn init(base_url: []const u8, database: []const u8, user: []const u8, password: []const u8, enabled: bool) ClickHouse {
        return .{
            .base_url = base_url,
            .database = database,
            .user = user,
            .password = password,
            .enabled = enabled,
        };
    }

    fn trimmedBase(self: *const ClickHouse) []const u8 {
        var base = self.base_url;
        while (base.len > 1 and base[base.len - 1] == '/') base = base[0 .. base.len - 1];
        return base;
    }

    /// Execute a query with the SQL text as the POST body. Returns a
    /// caller-owned response body. Never include response bodies in logs:
    /// ClickHouse error text can contain stack traces and query fragments.
    pub fn query(self: *const ClickHouse, allocator: std.mem.Allocator, sql: []const u8, max_bytes: usize) ![]u8 {
        if (!self.enabled) return error.ClickHouseUnconfigured;

        var client: std.http.Client = .{ .allocator = allocator };
        defer client.deinit();

        var url_buf = std.ArrayList(u8).init(allocator);
        defer url_buf.deinit();
        // `database` is validated as an SQL identifier by Config.
        try url_buf.writer().print("{s}/?database={s}", .{ self.trimmedBase(), self.database });

        var headers: [2]std.http.Header = undefined;
        var header_count: usize = 0;
        if (self.user.len > 0) {
            headers[header_count] = .{ .name = "X-ClickHouse-User", .value = self.user };
            header_count += 1;
        }
        if (self.password.len > 0) {
            headers[header_count] = .{ .name = "X-ClickHouse-Key", .value = self.password };
            header_count += 1;
        }

        var body = std.ArrayList(u8).init(allocator);
        errdefer body.deinit();

        const result = client.fetch(.{
            .location = .{ .url = url_buf.items },
            .method = .POST,
            .payload = sql,
            .response_storage = .{ .dynamic = &body },
            .max_append_size = max_bytes,
            .extra_headers = headers[0..header_count],
        }) catch |err| return err;

        if (@intFromEnum(result.status) != 200) return error.ClickHouseHttpStatus;
        return body.toOwnedSlice();
    }

    pub fn ping(self: *const ClickHouse, allocator: std.mem.Allocator) bool {
        if (!self.enabled) return false;
        const body = self.query(allocator, "SELECT 1 FORMAT TabSeparated", 1024) catch return false;
        defer allocator.free(body);
        const trimmed = std.mem.trim(u8, body, " \t\r\n");
        return std.mem.eql(u8, trimmed, "1");
    }
};

test "clickhouse disabled client refuses queries" {
    const ch = ClickHouse.init("http://127.0.0.1:1", "nexus", "", "", false);
    try std.testing.expectError(error.ClickHouseUnconfigured, ch.query(std.testing.allocator, "SELECT 1", 256));
    try std.testing.expect(!ch.ping(std.testing.allocator));
}
