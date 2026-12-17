import { describe, expect, it } from 'vitest';
import * as flatbuffers from 'flatbuffers';
import { TelemetryEnvelope, TelemetryKind, TimePoint } from '../src/protocol/nexus/telemetry.js';
import {
  ProtocolError,
  StreamClient,
  backoffDelay,
  decodeEnvelope,
  kindName,
  resolveWebSocketUrl,
  transportLabel,
  type StreamStatus,
} from '../src/lib/stream';

function buildEnvelope(schemaVersion = 1, eventId = 'evt-1', points = 2): Uint8Array {
  const builder = new flatbuffers.Builder(512);
  const eventIdOffset = builder.createString(eventId);
  const sourceOffset = builder.createString('cloudflare_radar');
  const sourceUrlOffset = builder.createString('https://example.invalid/radar');
  const seriesKeyOffset = builder.createString('attacks.layer7.requests.global');
  const labelOffset = builder.createString('Layer 7 mitigated attack requests');
  const unitOffset = builder.createString('requests');
  const payloadOffset = builder.createString('{"notice":"test fixture"}');

  const pointOffsets: flatbuffers.Offset[] = [];
  for (let i = 0; i < points; i += 1) {
    TimePoint.startTimePoint(builder);
    TimePoint.addTsMs(builder, BigInt(1_700_000_000_000 + i * 60_000));
    TimePoint.addValue(builder, 100 + i);
    pointOffsets.push(TimePoint.endTimePoint(builder));
  }
  const pointsVector = TelemetryEnvelope.createPointsVector(builder, pointOffsets);

  const root = TelemetryEnvelope.createTelemetryEnvelope(
    builder,
    schemaVersion,
    eventIdOffset,
    TelemetryKind.AttackL7,
    BigInt(1_700_000_000_000),
    BigInt(1_700_000_001_000),
    sourceOffset,
    sourceUrlOffset,
    BigInt(1_700_000_000_000),
    5,
    seriesKeyOffset,
    labelOffset,
    unitOffset,
    payloadOffset,
    pointsVector,
  );
  TelemetryEnvelope.finishTelemetryEnvelopeBuffer(builder, root);
  return builder.asUint8Array().slice();
}

function protocolCode(run: () => unknown): ProtocolError['code'] | null {
  try {
    run();
  } catch (error) {
    if (error instanceof ProtocolError) return error.code;
    throw error;
  }
  return null;
}

describe('FlatBuffers telemetry envelope decoding', () => {
  it('decodes a valid NXS1 v1 telemetry frame', () => {
    const frame = decodeEnvelope(buildEnvelope(1, 'evt-abc', 2));
    expect(frame.schemaVersion).toBe(1);
    expect(frame.eventId).toBe('evt-abc');
    expect(frame.kind).toBe(TelemetryKind.AttackL7);
    expect(frame.kindName).toBe('ATTACK_L7');
    expect(frame.source).toBe('cloudflare_radar');
    expect(frame.seriesKey).toBe('attacks.layer7.requests.global');
    expect(frame.unit).toBe('requests');
    expect(frame.confidence).toBe(5);
    expect(frame.pointsLength).toBe(2);
    expect(frame.fetchedAtMs).toBe(1_700_000_001_000);
    expect(frame.observedAtMs).toBe(1_700_000_000_000);
  });

  it('rejects an unsupported schema version instead of guessing fields', () => {
    expect(protocolCode(() => decodeEnvelope(buildEnvelope(2)))).toBe('UNSUPPORTED_SCHEMA');
  });

  it('rejects short frames and frames without the NXS1 identifier', () => {
    expect(protocolCode(() => decodeEnvelope(new Uint8Array([1, 2, 3])))).toBe('TOO_SHORT');

    const corrupted = buildEnvelope();
    corrupted[4] = corrupted[4]! ^ 0xff;
    expect(protocolCode(() => decodeEnvelope(corrupted))).toBe('BAD_IDENTIFIER');
  });

  it('maps all schema kinds to diagnostic labels', () => {
    expect(kindName(TelemetryKind.Geo)).toBe('GEO');
    expect(kindName(TelemetryKind.Flows)).toBe('FLOWS');
    expect(kindName(255)).toBe('UNKNOWN(255)');
  });
});

describe('stream transport helpers', () => {
  it('caps exponential reconnect backoff between 1s and 20s', () => {
    expect(backoffDelay(0)).toBe(1000);
    expect(backoffDelay(1)).toBe(2000);
    expect(backoffDelay(2)).toBe(4000);
    expect(backoffDelay(-3)).toBe(1000);
    expect(backoffDelay(10)).toBe(20_000);
    expect(backoffDelay(50)).toBe(20_000);
  });

  it('resolves relative WebSocket paths against page origin', () => {
    expect(resolveWebSocketUrl('/api/v1/stream', { protocol: 'http:', host: '127.0.0.1:5173' })).toBe(
      'ws://127.0.0.1:5173/api/v1/stream',
    );
    expect(resolveWebSocketUrl('/api/v1/stream', { protocol: 'https:', host: 'nexus.example' })).toBe(
      'wss://nexus.example/api/v1/stream',
    );
    expect(resolveWebSocketUrl('wss://relay.example/stream', { protocol: 'http:', host: 'x' })).toBe(
      'wss://relay.example/stream',
    );
  });

  it('connect() is a no-op when disabled (static demo mode)', async () => {
    const logs: string[] = [];
    const client = new StreamClient({ enabled: false, onLog: (line) => logs.push(line) });
    await client.connect();
    expect(client.getStatus()).toMatchObject({ mode: 'NONE', state: 'disconnected' });
    expect(logs.some((l) => l.includes('stream disabled'))).toBe(true);
  });

  it('reports the actual active transport label', () => {
    const base: StreamStatus = { mode: 'WEBSOCKET', state: 'connected', upstream: 'connected', attempt: 0 };
    expect(transportLabel(base)).toBe('WS');
    expect(transportLabel({ ...base, mode: 'WEBTRANSPORT' })).toBe('WT');
    expect(transportLabel({ ...base, state: 'connecting' })).toBe('SYNC');
    expect(transportLabel({ ...base, state: 'disconnected' })).toBe('OFF');
  });
});
