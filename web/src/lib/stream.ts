// Binary stream client: FlatBuffers envelope decoding, WebTransport attempt
// with quick fallback, and a reconnecting WebSocket fallback.

import * as flatbuffers from 'flatbuffers';
import { TelemetryEnvelope, TelemetryKind } from '../protocol/nexus/telemetry.js';

export const STREAM_SCHEMA_VERSION = 1;
export const WS_BACKOFF_MIN_MS = 1000;
export const WS_BACKOFF_MAX_MS = 20000;
export const WEBTRANSPORT_TIMEOUT_MS = 1500;

export type ProtocolErrorCode = 'TOO_SHORT' | 'BAD_IDENTIFIER' | 'UNSUPPORTED_SCHEMA' | 'DECODE_FAILED';

export class ProtocolError extends Error {
  code: ProtocolErrorCode;
  constructor(code: ProtocolErrorCode, message: string) {
    super(message);
    this.name = 'ProtocolError';
    this.code = code;
  }
}

export interface DecodedEnvelope {
  schemaVersion: number;
  eventId: string;
  kind: number;
  kindName: string;
  observedAtMs: number;
  fetchedAtMs: number;
  source: string;
  sourceUrl: string;
  lastUpdatedMs: number;
  confidence: number;
  seriesKey: string;
  label: string;
  unit: string;
  payloadJson: string;
  pointsLength: number;
}

const KIND_NAMES: Record<number, string> = {
  [TelemetryKind.AttackL3]: 'ATTACK_L3',
  [TelemetryKind.AttackL7]: 'ATTACK_L7',
  [TelemetryKind.BgpUpdates]: 'BGP_UPDATES',
  [TelemetryKind.Geo]: 'GEO',
  [TelemetryKind.Outages]: 'OUTAGES',
  [TelemetryKind.BgpEvents]: 'BGP_EVENTS',
  [TelemetryKind.Anomalies]: 'ANOMALIES',
  [TelemetryKind.Status]: 'STATUS',
  [TelemetryKind.Flows]: 'FLOWS',
};

export function kindName(kind: number): string {
  return KIND_NAMES[kind] ?? `UNKNOWN(${kind})`;
}

/**
 * Decode one binary WebSocket frame carrying a complete TelemetryEnvelope.
 * Verifies the NXS1 identifier and schema version before reading fields.
 */
export function decodeEnvelope(bytes: Uint8Array): DecodedEnvelope {
  if (bytes.byteLength < 8) {
    throw new ProtocolError('TOO_SHORT', `frame too short (${bytes.byteLength} bytes)`);
  }
  let envelope: TelemetryEnvelope;
  try {
    const bb = new flatbuffers.ByteBuffer(bytes);
    if (!TelemetryEnvelope.bufferHasIdentifier(bb)) {
      throw new ProtocolError('BAD_IDENTIFIER', 'missing NXS1 FlatBuffers file identifier');
    }
    envelope = TelemetryEnvelope.getRootAsTelemetryEnvelope(new flatbuffers.ByteBuffer(bytes));
  } catch (error) {
    if (error instanceof ProtocolError) throw error;
    throw new ProtocolError(
      'DECODE_FAILED',
      `flatbuffers verification failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const schemaVersion = Number(envelope.schemaVersion());
  if (schemaVersion !== STREAM_SCHEMA_VERSION) {
    throw new ProtocolError(
      'UNSUPPORTED_SCHEMA',
      `unsupported telemetry schema_version ${schemaVersion} (supported: ${STREAM_SCHEMA_VERSION})`,
    );
  }

  const kind = Number(envelope.kind());
  const observed = Number(envelope.observedAtMs());
  const fetched = Number(envelope.fetchedAtMs());
  const updated = Number(envelope.lastUpdatedMs());
  if (!Number.isFinite(observed) || !Number.isFinite(fetched) || !Number.isFinite(updated)) {
    throw new ProtocolError('DECODE_FAILED', 'envelope timestamp outside safe integer range');
  }

  return {
    schemaVersion,
    eventId: envelope.eventId() ?? '',
    kind,
    kindName: kindName(kind),
    observedAtMs: observed,
    fetchedAtMs: fetched,
    source: envelope.source() ?? '',
    sourceUrl: envelope.sourceUrl() ?? '',
    lastUpdatedMs: updated,
    confidence: Number(envelope.confidence()),
    seriesKey: envelope.seriesKey() ?? '',
    label: envelope.label() ?? '',
    unit: envelope.unit() ?? '',
    payloadJson: envelope.payloadJson() ?? '',
    pointsLength: Number(envelope.pointsLength()),
  };
}

export type TransportMode = 'NONE' | 'WEBSOCKET' | 'WEBTRANSPORT';
export type LinkState = 'connected' | 'connecting' | 'disconnected';
export type UpstreamState = 'connected' | 'disconnected' | 'unknown';

export interface StreamStatus {
  mode: TransportMode;
  state: LinkState;
  upstream: UpstreamState;
  attempt: number;
  lastError?: string;
}

export interface StreamControl {
  type: string;
  [key: string]: unknown;
}

export interface StreamClientOptions {
  /** When false, connect() is a no-op (static demo mode: no socket to open). */
  enabled?: boolean;
  /** Relative (default /api/v1/stream) or absolute ws:// / wss:// URL. */
  wsPath?: string;
  /** Optional WebTransport URL; empty disables the attempt. */
  webTransportUrl?: string;
  onEnvelope?: (envelope: DecodedEnvelope, byteLength: number) => void;
  onControl?: (control: StreamControl) => void;
  onRejected?: (reason: string, byteLength: number) => void;
  onStatus?: (status: StreamStatus) => void;
  onLog?: (line: string) => void;
}

export interface WebTransportLike {
  readonly ready: Promise<void>;
  readonly closed: Promise<unknown>;
  close(): void;
  readonly incomingUnidirectionalStreams?: ReadableStream<ReadableStream<Uint8Array>>;
  readonly datagrams?: { readonly readable: ReadableStream<Uint8Array> };
}

type WebTransportCtor = new (url: string) => WebTransportLike;

/** Capped exponential backoff: 1s, 2s, 4s, 8s, 16s, 20s, 20s ... */
export function backoffDelay(attempt: number): number {
  const safe = Number.isFinite(attempt) ? Math.max(0, Math.floor(attempt)) : 0;
  const exponent = Math.min(safe, 10);
  return Math.min(WS_BACKOFF_MAX_MS, WS_BACKOFF_MIN_MS * 2 ** exponent);
}

/** Resolve a relative gateway WS path against the current page origin. */
export function resolveWebSocketUrl(path: string, locationLike?: Pick<Location, 'protocol' | 'host'>): string {
  if (/^wss?:\/\//i.test(path)) return path;
  const loc = locationLike ?? (typeof location !== 'undefined' ? location : null);
  if (!loc) return path;
  const protocol = loc.protocol === 'https:' ? 'wss:' : 'ws:';
  try {
    return new URL(path, `${protocol}//${loc.host}`).toString();
  } catch {
    return `${protocol}//${loc.host}${path.startsWith('/') ? '' : '/'}${path}`;
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function defaultWsPath(): string {
  return import.meta.env.VITE_GATEWAY_WS || '/api/v1/stream';
}

function defaultWebTransportUrl(): string {
  return import.meta.env.VITE_WEBTRANSPORT_URL || '';
}

export class StreamClient {
  private readonly opts: StreamClientOptions;
  private readonly wsPath: string;
  private readonly webTransportUrl: string;

  private ws: WebSocket | null = null;
  private wt: WebTransportLike | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeats = 0;
  private destroyed = false;
  private connecting = false;
  private attempt = 0;
  private status: StreamStatus = {
    mode: 'NONE',
    state: 'disconnected',
    upstream: 'unknown',
    attempt: 0,
  };

  constructor(options: StreamClientOptions = {}) {
    this.opts = options;
    this.wsPath = options.wsPath ?? defaultWsPath();
    this.webTransportUrl = options.webTransportUrl ?? defaultWebTransportUrl();
  }

  getStatus(): StreamStatus {
    return { ...this.status };
  }

  private setStatus(patch: Partial<StreamStatus>): void {
    this.status = { ...this.status, ...patch };
    this.opts.onStatus?.({ ...this.status });
  }

  private log(line: string): void {
    this.opts.onLog?.(line);
  }

  /** Start connecting. Tries WebTransport only when configured, then falls back. */
  async connect(): Promise<void> {
    if (this.opts.enabled === false) {
      this.log('gateway stream disabled (static/live public mode)');
      return;
    }
    if (this.destroyed || this.connecting || this.status.state === 'connected') return;
    this.connecting = true;
    this.setStatus({ state: 'connecting', attempt: this.attempt, lastError: undefined });
    try {
      if (this.webTransportUrl && typeof window !== 'undefined') {
        const ok = await this.tryWebTransport(this.webTransportUrl);
        if (ok) return;
        if (this.destroyed) return;
      }
      this.openWebSocket();
    } finally {
      this.connecting = false;
    }
  }

  /** Permanently close the client and cancel reconnect timers. */
  close(): void {
    this.destroyed = true;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        ws.close();
      } catch {
        // Ignore close failures during teardown.
      }
    }
    const wt = this.wt;
    this.wt = null;
    if (wt) {
      try {
        wt.close();
      } catch {
        // Ignore close failures during teardown.
      }
    }
    this.setStatus({ mode: 'NONE', state: 'disconnected', upstream: 'unknown', attempt: 0 });
  }

  private scheduleReconnect(reason?: string): void {
    if (this.destroyed) return;
    if (this.reconnectTimer !== null) return;
    const delay = backoffDelay(this.attempt);
    this.attempt += 1;
    this.setStatus({
      state: 'disconnected',
      attempt: this.attempt,
      lastError: reason,
      upstream: 'unknown',
    });
    this.log(`link down${reason ? ` (${reason})` : ''}; retry ${this.attempt} in ${delay}ms`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.destroyed) void this.connect();
    }, delay);
  }

  /* ---------------------------------------------------------------------- */
  /* WebTransport (optional; requires HTTPS + HTTP/3 capable relay)          */
  /* ---------------------------------------------------------------------- */

  private getWebTransportCtor(): WebTransportCtor | null {
    const candidate = (globalThis as unknown as { WebTransport?: WebTransportCtor }).WebTransport;
    return typeof candidate === 'function' ? candidate : null;
  }

  private async tryWebTransport(url: string): Promise<boolean> {
    const Ctor = this.getWebTransportCtor();
    if (!Ctor) {
      this.log('WebTransport API unavailable; using WebSocket fallback');
      return false;
    }
    let transport: WebTransportLike | null = null;
    try {
      transport = new Ctor(url);
      await withTimeout(transport.ready, WEBTRANSPORT_TIMEOUT_MS, 'WebTransport ready timeout');
      if (this.destroyed) {
        try {
          transport.close();
        } catch {
          // Teardown race.
        }
        return true;
      }
      this.wt = transport;
      this.ws = null;
      this.attempt = 0;
      this.heartbeats = 0;
      this.setStatus({
        mode: 'WEBTRANSPORT',
        state: 'connected',
        upstream: 'unknown',
        attempt: 0,
        lastError: undefined,
      });
      this.log(`WebTransport connected: ${url}`);
      void this.pumpWebTransport(transport);
      void transport.closed.then(
        () => {
          if (this.wt === transport && !this.destroyed) {
            this.wt = null;
            this.scheduleReconnect('WebTransport closed');
          }
        },
        (error: unknown) => {
          if (this.wt === transport && !this.destroyed) {
            this.wt = null;
            this.scheduleReconnect(`WebTransport closed: ${String(error)}`);
          }
        },
      );
      return true;
    } catch (error) {
      try {
        transport?.close();
      } catch {
        // Ignore cleanup errors.
      }
      this.log(
        `WebTransport attempt failed (${error instanceof Error ? error.message : String(error)}); using WebSocket fallback`,
      );
      return false;
    }
  }

  private async pumpWebTransport(transport: WebTransportLike): Promise<void> {
    const readStream = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
      const reader = stream.getReader();
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value && value.byteLength) this.handleBinary(value);
        }
      } catch (error) {
        if (this.wt === transport) {
          this.log(`WebTransport stream ended: ${error instanceof Error ? error.message : String(error)}`);
        }
      } finally {
        try {
          reader.releaseLock();
        } catch {
          // Lock already released.
        }
      }
    };

    if (transport.datagrams?.readable) {
      void readStream(transport.datagrams.readable);
    }
    const incoming = transport.incomingUnidirectionalStreams;
    if (incoming) {
      const reader = incoming.getReader();
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value) void readStream(value);
        }
      } catch (error) {
        if (this.wt === transport) {
          this.log(`WebTransport incoming stream ended: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
  }

  /* ---------------------------------------------------------------------- */
  /* WebSocket fallback                                                      */
  /* ---------------------------------------------------------------------- */

  private openWebSocket(): void {
    if (this.destroyed) return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return;

    const url = resolveWebSocketUrl(this.wsPath);
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch (error) {
      this.scheduleReconnect(`WebSocket open failed: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    socket.binaryType = 'arraybuffer';
    this.ws = socket;
    this.setStatus({ mode: 'WEBSOCKET', state: 'connecting', attempt: this.attempt });

    socket.onopen = () => {
      if (this.ws !== socket || this.destroyed) return;
      this.attempt = 0;
      this.setStatus({
        mode: 'WEBSOCKET',
        state: 'connected',
        upstream: 'unknown',
        attempt: 0,
        lastError: undefined,
      });
      this.log(`WebSocket connected: ${url}`);
    };

    socket.onmessage = (event: MessageEvent) => {
      if (this.ws !== socket || this.destroyed) return;
      const data: unknown = event.data;
      if (typeof data === 'string') {
        this.handleControlText(data);
        return;
      }
      if (data instanceof ArrayBuffer) {
        this.handleBinary(new Uint8Array(data));
        return;
      }
      if (ArrayBuffer.isView(data)) {
        this.handleBinary(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
        return;
      }
      if (typeof Blob !== 'undefined' && data instanceof Blob) {
        void data.arrayBuffer().then(
          (buffer) => {
            if (this.ws === socket && !this.destroyed) this.handleBinary(new Uint8Array(buffer));
          },
          (error: unknown) => this.reject(`blob read failed: ${String(error)}`, data.size),
        );
        return;
      }
      this.reject('unsupported WebSocket message type', 0);
    };

    socket.onerror = () => {
      if (this.ws !== socket || this.destroyed) return;
      this.log('WebSocket error');
    };

    socket.onclose = (event: CloseEvent) => {
      if (this.ws !== socket) return;
      this.ws = null;
      if (this.destroyed) return;
      this.scheduleReconnect(`WebSocket closed (${event.code}${event.reason ? ` ${event.reason}` : ''})`);
    };
  }

  private reject(reason: string, byteLength: number): void {
    this.opts.onRejected?.(reason, byteLength);
  }

  private handleBinary(bytes: Uint8Array): void {
    let envelope: DecodedEnvelope;
    try {
      envelope = decodeEnvelope(bytes);
    } catch (error) {
      if (error instanceof ProtocolError) {
        this.reject(`${error.code}: ${error.message}`, bytes.byteLength);
      } else {
        this.reject(`decode failed: ${error instanceof Error ? error.message : String(error)}`, bytes.byteLength);
      }
      return;
    }
    this.opts.onEnvelope?.(envelope, bytes.byteLength);
  }

  private handleControlText(raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.reject('invalid JSON text control frame', raw.length);
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      this.reject('text control frame is not an object', raw.length);
      return;
    }
    const control = parsed as StreamControl;
    if (typeof control.type !== 'string') {
      this.reject('text control frame missing type', raw.length);
      return;
    }
    if (control.type === 'hello') {
      const schema = Number(control.schema_version);
      if (Number.isFinite(schema) && schema !== STREAM_SCHEMA_VERSION) {
        this.log(`gateway hello advertises schema ${schema}; supported ${STREAM_SCHEMA_VERSION}`);
      }
    } else if (control.type === 'upstream') {
      const upstream: UpstreamState =
        control.state === 'connected' ? 'connected' : control.state === 'disconnected' ? 'disconnected' : 'unknown';
      this.setStatus({ upstream });
    } else if (control.type === 'heartbeat') {
      this.heartbeats += 1;
    }
    this.opts.onControl?.(control);
  }
}

/** Combine a status into the compact label shown in the terminal chrome. */
export function transportLabel(status: StreamStatus): string {
  if (status.state === 'connected') return status.mode === 'WEBTRANSPORT' ? 'WT' : 'WS';
  if (status.state === 'connecting') return 'SYNC';
  return 'OFF';
}
