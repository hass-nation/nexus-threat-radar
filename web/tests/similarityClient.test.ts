import { describe, expect, it, vi } from 'vitest';
import { createSimilarityClient } from '../src/lib/similarityClient';
import type {
  SimilarityWorkerRequest,
  SimilarityWorkerResponse,
} from '../src/lib/similarityProtocol';

class FakeWorker {
  readonly listeners = new Map<string, Set<(event: unknown) => void>>();
  readonly posted: SimilarityWorkerRequest[] = [];
  terminated = false;

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  postMessage(message: SimilarityWorkerRequest): void {
    this.posted.push(message);
  }

  terminate(): void {
    this.terminated = true;
  }

  send(message: SimilarityWorkerResponse): void {
    for (const listener of this.listeners.get('message') ?? []) {
      listener({ data: message });
    }
  }

  failStartup(): void {
    for (const listener of this.listeners.get('error') ?? []) {
      listener({});
    }
  }
}

function setup(timeoutMs = 1000) {
  const workers: FakeWorker[] = [];
  const client = createSimilarityClient({
    timeoutMs,
    createWorker: () => {
      const worker = new FakeWorker();
      workers.push(worker);
      return worker as unknown as Worker;
    },
  });
  return { client, workers };
}

describe('local similarity worker client', () => {
  it('posts titles and routes progress, embedding and results by request id', async () => {
    const { client, workers } = setup();
    const firstProgress: number[] = [];
    const secondProgress: number[] = [];
    let firstEmbedding = 0;
    let secondEmbedding = 0;
    const first = client.embed(['First title'], {
      onProgress: (percent) => firstProgress.push(percent),
      onEmbedding: () => {
        firstEmbedding += 1;
      },
    });
    const second = client.embed(['Second title'], {
      onProgress: (percent) => secondProgress.push(percent),
      onEmbedding: () => {
        secondEmbedding += 1;
      },
    });
    const worker = workers[0];
    expect(worker.posted).toHaveLength(2);
    expect(worker.posted[0]).toEqual({
      type: 'embed',
      requestId: 1,
      texts: ['First title'],
    });
    expect(worker.posted[1]).toEqual({
      type: 'embed',
      requestId: 2,
      texts: ['Second title'],
    });

    worker.send({ type: 'progress', requestId: 1, progress: 42 });
    worker.send({ type: 'embedding', requestId: 1 });
    worker.send({ type: 'progress', requestId: 2, progress: 7 });
    worker.send({ type: 'progress', requestId: 2, progress: 150 });
    expect(firstProgress).toEqual([42]);
    expect(secondProgress).toEqual([7, 100]);
    expect(firstEmbedding).toBe(1);
    expect(secondEmbedding).toBe(0);

    worker.send({ type: 'result', requestId: 1, vectors: [[1, 0]] });
    worker.send({ type: 'error', requestId: 2, message: 'A row title is empty' });
    await expect(first).resolves.toEqual([[1, 0]]);
    await expect(second).rejects.toThrow('A row title is empty');
    client.dispose();
  });

  it('rejects a failed request and keeps the worker for the next request', async () => {
    const { client, workers } = setup();
    const failed = client.embed(['bad']);
    workers[0].send({ type: 'error', requestId: 1, message: 'model failed' });
    await expect(failed).rejects.toThrow('model failed');
    expect(workers[0].terminated).toBe(false);

    const next = client.embed(['good']);
    workers[0].send({ type: 'result', requestId: 2, vectors: [[0, 1]] });
    await expect(next).resolves.toEqual([[0, 1]]);
    expect(workers).toHaveLength(1);
    client.dispose();
  });

  it('rejects pending work, terminates the worker and restarts after a worker error', async () => {
    const { client, workers } = setup();
    const pending = client.embed(['alpha']);
    workers[0].failStartup();
    await expect(pending).rejects.toThrow('worker failed to start or stopped');
    expect(workers[0].terminated).toBe(true);

    const retry = client.embed(['beta']);
    expect(workers).toHaveLength(2);
    workers[1].send({ type: 'result', requestId: 2, vectors: [[1, 1]] });
    await expect(retry).resolves.toEqual([[1, 1]]);
    client.dispose();
  });

  it('times out stalled work, stops the worker and allows a later retry', async () => {
    vi.useFakeTimers();
    try {
      const { client, workers } = setup(500);
      const stalled = client.embed(['slow']);
      const rejection = stalled.then(
        () => null,
        (error: Error) => error,
      );
      await vi.advanceTimersByTimeAsync(500);
      const error = await rejection;
      expect(error?.message).toContain('timed out');
      expect(workers[0].terminated).toBe(true);

      // A late message from the stopped worker is ignored.
      workers[0].send({ type: 'result', requestId: 1, vectors: [[0]] });
      const retry = client.embed(['fast']);
      expect(workers).toHaveLength(2);
      workers[1].send({ type: 'result', requestId: 2, vectors: [[2, 3]] });
      await expect(retry).resolves.toEqual([[2, 3]]);
      client.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects pending work on dispose and refuses new requests', async () => {
    const { client, workers } = setup();
    const pending = client.embed(['alpha']);
    client.dispose();
    await expect(pending).rejects.toThrow('closed');
    expect(workers[0].terminated).toBe(true);
    await expect(client.embed(['beta'])).rejects.toThrow('closed');
  });
});
