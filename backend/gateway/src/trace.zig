const std = @import("std");

pub const TraceContext = struct {
    /// 32 lowercase hex characters.
    trace_id: [32]u8,
    /// 16 lowercase hex characters for this span.
    span_id: [16]u8,
    sampled: bool = true,

    pub fn generate() TraceContext {
        var raw_trace: [16]u8 = undefined;
        var raw_span: [8]u8 = undefined;
        std.crypto.random.bytes(&raw_trace);
        std.crypto.random.bytes(&raw_span);
        // A zero trace id / span id is invalid in W3C Trace Context.
        raw_trace[0] |= 1;
        raw_span[0] |= 1;
        var ctx: TraceContext = undefined;
        ctx.trace_id = std.fmt.bytesToHex(raw_trace, .lower);
        ctx.span_id = std.fmt.bytesToHex(raw_span, .lower);
        ctx.sampled = true;
        return ctx;
    }

    /// Initialise from an inbound traceparent. The trace id is preserved, a new
    /// span id is generated, and the sampled flag is forced on (this gateway
    /// always records a span). Invalid input produces a fresh trace.
    pub fn fromInbound(header: ?[]const u8) TraceContext {
        if (header) |h| {
            if (parseInbound(h)) |inbound| {
                var ctx = generate();
                ctx.trace_id = inbound.trace_id;
                ctx.sampled = true;
                return ctx;
            }
        }
        return generate();
    }

    /// Write "00-<trace_id>-<span_id>-01" into `buf` and return the slice.
    pub fn traceparent(self: *const TraceContext, buf: *[55]u8) []const u8 {
        @memcpy(buf[0..3], "00-");
        @memcpy(buf[3..35], &self.trace_id);
        buf[35] = '-';
        @memcpy(buf[36..52], &self.span_id);
        @memcpy(buf[52..55], if (self.sampled) "-01" else "-00");
        return buf[0..55];
    }
};

pub const Inbound = struct {
    trace_id: [32]u8,
    parent_id: [16]u8,
    flags: u8,
};

fn isLowerHex(c: u8) bool {
    return (c >= '0' and c <= '9') or (c >= 'a' and c <= 'f');
}

fn normalizeHex(dst: []u8, src: []const u8) bool {
    if (dst.len != src.len) return false;
    var nonzero = false;
    for (src, 0..) |c, i| {
        const lower: u8 = if (c >= 'A' and c <= 'F') c + ('a' - 'A') else c;
        if (!isLowerHex(lower)) return false;
        if (lower != '0') nonzero = true;
        dst[i] = lower;
    }
    return nonzero;
}

pub fn parseInbound(header: []const u8) ?Inbound {
    // version(2) "-" trace-id(32) "-" parent-id(16) "-" flags(2)
    if (header.len < 55) return null;
    if (header.len > 55) {
        // Future versions may append fields after a dash. Version 00 is strict.
        if (header.len > 56 or header[55] != '-') return null;
    }
    if (header[2] != '-' or header[35] != '-' or header[52] != '-') return null;
    if (!isLowerHex(header[0]) or !isLowerHex(header[1])) return null;
    if (header[0] != '0' or header[1] != '0') return null; // only version 00 is defined here
    var inbound: Inbound = undefined;
    if (!normalizeHex(&inbound.trace_id, header[3..35])) return null;
    if (!normalizeHex(&inbound.parent_id, header[36..52])) return null;
    if (!isLowerHex(header[53]) or !isLowerHex(header[54])) return null;
    inbound.flags = (hexVal(header[53]) << 4) | hexVal(header[54]);
    return inbound;
}

fn hexVal(c: u8) u8 {
    return switch (c) {
        '0'...'9' => c - '0',
        'a'...'f' => c - 'a' + 10,
        'A'...'F' => c - 'A' + 10,
        else => 0,
    };
}

test "trace context parses W3C example and preserves trace id" {
    const hdr = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
    const parsed = parseInbound(hdr) orelse return error.TestExpectedTraceparent;
    try std.testing.expectEqualStrings("4bf92f3577b34da6a3ce929d0e0e4736", &parsed.trace_id);
    try std.testing.expectEqualStrings("00f067aa0ba902b7", &parsed.parent_id);
    try std.testing.expectEqual(@as(u8, 1), parsed.flags);

    const ctx = TraceContext.fromInbound(hdr);
    try std.testing.expectEqualStrings("4bf92f3577b34da6a3ce929d0e0e4736", &ctx.trace_id);
    var buf: [55]u8 = undefined;
    const out = ctx.traceparent(&buf);
    try std.testing.expectEqual(@as(usize, 55), out.len);
    try std.testing.expect(std.mem.startsWith(u8, out, "00-4bf92f3577b34da6a3ce929d0e0e4736-"));
    try std.testing.expect(std.mem.endsWith(u8, out, "-01"));
}

test "trace context rejects malformed headers and generates valid output" {
    try std.testing.expect(parseInbound("") == null);
    try std.testing.expect(parseInbound("00-00000000000000000000000000000000-00f067aa0ba902b7-01") == null);
    try std.testing.expect(parseInbound("00-4bf92f3577b34da6a3ce929d0e0e4736-0000000000000000-01") == null);
    try std.testing.expect(parseInbound("01-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01") == null);
    try std.testing.expect(parseInbound("00-4bf92f3577b34da6a3ce929d0e0e473g-00f067aa0ba902b7-01") == null);

    const ctx = TraceContext.generate();
    var buf: [55]u8 = undefined;
    const out = ctx.traceparent(&buf);
    try std.testing.expectEqual(@as(usize, 55), out.len);
    try std.testing.expect(out[2] == '-' and out[35] == '-' and out[52] == '-');
    try std.testing.expect(parseInbound(out) != null);
}
