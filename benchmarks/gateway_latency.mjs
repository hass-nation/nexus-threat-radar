#!/usr/bin/env node
// Measures end-to-end HTTP latency for one gateway endpoint (default: cached
// /api/v1/overview). Node's fetch opens a new TCP connection per request
// because the gateway sends Connection: close; numbers therefore include
// loopback TCP setup and are an upper bound on cache-only latency.
//
// Usage:
//   node benchmarks/gateway_latency.mjs [url] [requests] [warmup] [label]
// Output: JSON on stdout. No synthetic data is created by this script.

const url = process.argv[2] ?? 'http://127.0.0.1:8080/api/v1/overview';
const requests = Number(process.argv[3] ?? 300);
const warmup = Number(process.argv[4] ?? 30);
const label = process.argv[5] ?? 'gateway';

const agent = new (await import('node:http')).Agent({ keepAlive: false });

function once() {
  return new Promise((resolve, reject) => {
    const started = process.hrtime.bigint();
    import('node:http').then(({ get }) => {
      const req = get(url, { agent }, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
          if (res.statusCode !== 200) {
            reject(new Error(`HTTP ${res.statusCode}: ${Buffer.concat(chunks).toString().slice(0, 200)}`));
            return;
          }
          resolve(elapsedMs);
        });
      });
      req.on('error', reject);
      req.setTimeout(10_000, () => req.destroy(new Error('timeout')));
    });
  });
}

for (let i = 0; i < warmup; i += 1) await once();

const latencies = [];
const wallStart = process.hrtime.bigint();
for (let i = 0; i < requests; i += 1) latencies.push(await once());
const wallMs = Number(process.hrtime.bigint() - wallStart) / 1e6;

const sorted = [...latencies].sort((a, b) => a - b);
const pct = (p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
const round = (value, digits = 3) => Number(value.toFixed(digits));
const mean = latencies.reduce((sum, value) => sum + value, 0) / latencies.length;

const report = {
  label,
  endpoint: url,
  timestamp_utc: new Date().toISOString(),
  requests,
  warmup,
  concurrency: 1,
  methodology: 'Sequential HTTP GET per request (new loopback TCP connection per request, Connection: close); latency = time from request start until response body fully received.',
  latency_ms: {
    min: round(sorted[0]),
    p50: round(pct(50)),
    p90: round(pct(90)),
    p95: round(pct(95)),
    p99: round(pct(99)),
    max: round(sorted[sorted.length - 1]),
    mean: round(mean),
  },
  throughput_rps: round((requests / wallMs) * 1000, 1),
  wall_ms: round(wallMs, 1),
  requests_over_100ms: latencies.filter((value) => value >= 100).length,
  node_version: process.version,
  platform: `${process.platform}-${process.arch}`,
};
console.log(JSON.stringify(report, null, 2));
