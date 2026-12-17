const std = @import("std");

pub const Stats = struct {
    entries: u32,
    hits: u64,
    misses: u64,
};

/// Single-entry TTL cache for the overview document. Entries are invalidated
/// when a new telemetry frame arrives. Returned bodies are caller-owned copies,
/// so readers never hold pointers into mutex-protected memory.
pub const OverviewCache = struct {
    allocator: std.mem.Allocator,
    mutex: std.Thread.Mutex = .{},
    entry: ?Entry = null,
    epoch: u64 = 0,
    hits: u64 = 0,
    misses: u64 = 0,

    const Entry = struct {
        body: []u8,
        expires_at_ms: i64,
        epoch: u64,
    };

    pub fn init(allocator: std.mem.Allocator) OverviewCache {
        return .{ .allocator = allocator };
    }

    pub fn deinit(self: *OverviewCache) void {
        self.mutex.lock();
        defer self.mutex.unlock();
        if (self.entry) |e| self.allocator.free(e.body);
        self.entry = null;
    }

    /// Returns a caller-owned copy on a fresh hit, otherwise null.
    pub fn get(self: *OverviewCache, now_ms: i64, allocator: std.mem.Allocator) !?[]u8 {
        self.mutex.lock();
        defer self.mutex.unlock();

        if (self.entry) |e| {
            const fresh = now_ms < e.expires_at_ms and e.epoch == self.epoch;
            if (fresh) {
                const copy = allocator.dupe(u8, e.body) catch |err| {
                    self.misses += 1;
                    return err;
                };
                self.hits += 1;
                return copy;
            }
            self.allocator.free(e.body);
            self.entry = null;
        }
        self.misses += 1;
        return null;
    }

    pub fn put(self: *OverviewCache, body: []const u8, now_ms: i64, ttl_ms: i64) !void {
        const copy = try self.allocator.dupe(u8, body);
        errdefer self.allocator.free(copy);
        self.mutex.lock();
        defer self.mutex.unlock();
        if (self.entry) |e| self.allocator.free(e.body);
        self.entry = .{
            .body = copy,
            .expires_at_ms = now_ms + ttl_ms,
            .epoch = self.epoch,
        };
    }

    /// Any telemetry arrival invalidates the cached overview. The epoch check
    /// closes the race where a fetch started before invalidation finishes after
    /// it and tries to store an older body.
    pub fn invalidate(self: *OverviewCache) void {
        self.mutex.lock();
        defer self.mutex.unlock();
        self.epoch +%= 1;
        if (self.entry) |e| self.allocator.free(e.body);
        self.entry = null;
    }

    pub fn currentEpoch(self: *OverviewCache) u64 {
        self.mutex.lock();
        defer self.mutex.unlock();
        return self.epoch;
    }

    /// Store only if no invalidation happened since `epoch_at_start`.
    pub fn putIfEpoch(self: *OverviewCache, body: []const u8, now_ms: i64, ttl_ms: i64, epoch_at_start: u64) !bool {
        const copy = try self.allocator.dupe(u8, body);
        errdefer self.allocator.free(copy);
        self.mutex.lock();
        defer self.mutex.unlock();
        if (epoch_at_start != self.epoch) {
            self.allocator.free(copy);
            return false;
        }
        if (self.entry) |e| self.allocator.free(e.body);
        self.entry = .{
            .body = copy,
            .expires_at_ms = now_ms + ttl_ms,
            .epoch = self.epoch,
        };
        return true;
    }

    pub fn stats(self: *OverviewCache) Stats {
        self.mutex.lock();
        defer self.mutex.unlock();
        return .{
            .entries = if (self.entry != null) 1 else 0,
            .hits = self.hits,
            .misses = self.misses,
        };
    }
};

test "cache serves within TTL, expires, and counts hits/misses" {
    var cache = OverviewCache.init(std.testing.allocator);
    defer cache.deinit();

    try std.testing.expect((try cache.get(1000, std.testing.allocator)) == null);
    try cache.put("{\"v\":1}", 1000, 500);
    try std.testing.expectEqual(@as(u32, 1), cache.stats().entries);

    const hit = (try cache.get(1499, std.testing.allocator)) orelse return error.TestExpectedHit;
    defer std.testing.allocator.free(hit);
    try std.testing.expectEqualStrings("{\"v\":1}", hit);

    // At exactly expires_at the entry is expired.
    try std.testing.expect((try cache.get(1500, std.testing.allocator)) == null);
    try std.testing.expectEqual(@as(u32, 0), cache.stats().entries);

    const s = cache.stats();
    try std.testing.expectEqual(@as(u64, 1), s.hits);
    try std.testing.expectEqual(@as(u64, 2), s.misses);
}

test "cache invalidation drops stale body and rejects late writes" {
    var cache = OverviewCache.init(std.testing.allocator);
    defer cache.deinit();

    const epoch_before = cache.currentEpoch();
    try cache.put("old", 100, 5000);
    cache.invalidate();
    try std.testing.expect((try cache.get(200, std.testing.allocator)) == null);

    const stored = try cache.putIfEpoch("late", 300, 5000, epoch_before);
    try std.testing.expect(!stored);
    try std.testing.expect((try cache.get(400, std.testing.allocator)) == null);

    const epoch_now = cache.currentEpoch();
    try std.testing.expect(try cache.putIfEpoch("fresh", 500, 5000, epoch_now));
    const hit = (try cache.get(600, std.testing.allocator)) orelse return error.TestExpectedFreshHit;
    defer std.testing.allocator.free(hit);
    try std.testing.expectEqualStrings("fresh", hit);
}
