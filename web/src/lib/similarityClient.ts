// Main-thread client for the local similarity Web Worker.

import { SIMILARITY_TIMEOUT_MS } from './similarity';
import type {
  SimilarityWorkerRequest,
  SimilarityWorkerResponse,
} from './similarityProtocol';

export interface SimilarityEmbedHandlers {
  /** Model download progress, 0 to 100. */
  onProgress?: (percent: number) => void;
  /** Called when the model is loaded and title embedding starts. */
  onEmbedding?: () => void;
}

export interface SimilarityClient {
  embed(texts: string[], handlers?: SimilarityEmbedHandlers): Promise<number[][]>;
  dispose(): void;
}

export interface SimilarityClientOptions {
  /** Test seam: replace the Worker constructor. */
  createWorker?: () => Worker;
  /** Maximum time to wait for model load plus embeddings. */
  timeoutMs?: number;
}

interface PendingRequest {
  resolve: (vectors: number[][]) => void;
  reject: (error: Error) => void;
  handlers?: SimilarityEmbedHandlers;
  timer: ReturnType<typeof setTimeout> | null;
}

const TIMEOUT_MESSAGE = 'Local model timed out. Check your connection, then retry.';

export function createSimilarityClient(options: SimilarityClientOptions = {}): SimilarityClient {
  const timeoutMs = options.timeoutMs ?? SIMILARITY_TIMEOUT_MS;
  const createWorker =
    options.createWorker ??
    (() =>
      new Worker(new URL('../workers/similarity.worker.ts', import.meta.url), {
        type: 'module',
      }));
  let worker: Worker | null = null;
  let nextRequestId = 1;
  let disposed = false;
  const pending = new Map<number, PendingRequest>();

  const clearPending = (): PendingRequest[] => {
    const items = [...pending.values()];
    pending.clear();
    for (const item of items) {
      if (item.timer !== null) clearTimeout(item.timer);
    }
    return items;
  };

  const failAll = (message: string): void => {
    const items = clearPending();
    worker?.terminate();
    worker = null;
    for (const item of items) item.reject(new Error(message));
  };

  const stopStalledWorker = (): void => {
    worker?.terminate();
    worker = null;
    const items = clearPending();
    for (const item of items) item.reject(new Error(TIMEOUT_MESSAGE));
  };

  const ensureWorker = (): Worker => {
    if (worker) return worker;
    if (disposed) throw new Error('Local similarity worker is closed');
    const next = createWorker();
    next.addEventListener('message', (event: MessageEvent<SimilarityWorkerResponse>) => {
      const message = event.data;
      if (!message || typeof message !== 'object') return;
      const item = pending.get(message.requestId);
      if (!item) return;
      if (message.type === 'progress') {
        if (typeof message.progress !== 'number') return;
        const percent = Math.max(0, Math.min(100, message.progress));
        item.handlers?.onProgress?.(percent);
        return;
      }
      if (message.type === 'embedding') {
        item.handlers?.onEmbedding?.();
        return;
      }
      pending.delete(message.requestId);
      if (item.timer !== null) clearTimeout(item.timer);
      if (message.type === 'result') {
        if (Array.isArray(message.vectors)) item.resolve(message.vectors);
        else item.reject(new Error('Local model returned no vectors'));
      } else {
        item.reject(new Error(message.message || 'Local model failed'));
      }
    });
    next.addEventListener('error', () => {
      failAll('Local model worker failed to start or stopped');
    });
    worker = next;
    return next;
  };

  return {
    embed(texts, handlers) {
      let target: Worker;
      try {
        target = ensureWorker();
      } catch (error) {
        return Promise.reject(error instanceof Error ? error : new Error(String(error)));
      }
      const requestId = nextRequestId;
      nextRequestId += 1;
      return new Promise<number[][]>((resolve, reject) => {
        const timer = setTimeout(() => stopStalledWorker(), timeoutMs);
        pending.set(requestId, { resolve, reject, handlers, timer });
        const message: SimilarityWorkerRequest = { type: 'embed', requestId, texts };
        try {
          target.postMessage(message);
        } catch (error) {
          pending.delete(requestId);
          clearTimeout(timer);
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
    },
    dispose() {
      disposed = true;
      const items = clearPending();
      worker?.terminate();
      worker = null;
      for (const item of items) item.reject(new Error('Local similarity worker is closed'));
    },
  };
}
