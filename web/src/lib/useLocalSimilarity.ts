// State machine for opt-in local headline similarity in a SituationPane.

import { createSignal, onCleanup, type Accessor } from 'solid-js';
import {
  buildSimilarityPool,
  rankSimilarEvents,
  type SimilarityMatch,
} from './similarity';
import { createSimilarityClient, type SimilarityClient } from './similarityClient';
import type { SituationEvent } from './situation';

export type SimilarityState =
  | { phase: 'idle' }
  | { phase: 'loading-model'; seed: SituationEvent; progress: number | null }
  | { phase: 'embedding'; seed: SituationEvent; progress: number | null }
  | {
      phase: 'ready';
      seed: SituationEvent;
      matches: SimilarityMatch[];
      totalMatches: number;
      searched: number;
      eligibleTotal: number;
    }
  | { phase: 'error'; seed: SituationEvent; message: string };

export interface LocalSimilarityController {
  state: Accessor<SimilarityState>;
  start(seed: SituationEvent): Promise<void>;
  /** Return to the list. Cancels and stops an in-flight model load. */
  clear(): void;
  /** Drop the panel without stopping a background model load (scope change). */
  reset(): void;
}

export function createLocalSimilarity(options: {
  getEvents: () => readonly SituationEvent[];
  createClient?: () => SimilarityClient;
}): LocalSimilarityController {
  const [state, setState] = createSignal<SimilarityState>({ phase: 'idle' });
  let client: SimilarityClient | null = null;
  let requestSeq = 0;
  let modelLoaded = false;

  onCleanup(() => {
    requestSeq += 1;
    client?.dispose();
    client = null;
  });

  const reset = () => {
    requestSeq += 1;
    setState({ phase: 'idle' });
  };

  const clear = () => {
    requestSeq += 1;
    const current = state();
    if (current.phase === 'loading-model' || current.phase === 'embedding') {
      client?.dispose();
      client = null;
      modelLoaded = false;
    }
    setState({ phase: 'idle' });
  };

  const start = async (seed: SituationEvent) => {
    const pool = buildSimilarityPool(options.getEvents(), seed.id);
    if (!pool.items.some((event) => event.id === seed.id)) return;
    const seq = requestSeq + 1;
    requestSeq = seq;
    setState({
      phase: modelLoaded ? 'embedding' : 'loading-model',
      seed,
      progress: null,
    });
    try {
      client ??= options.createClient ? options.createClient() : createSimilarityClient();
      const vectors = await client.embed(
        pool.items.map((event) => event.title),
        {
          onProgress: (percent) => {
            if (seq !== requestSeq) return;
            setState((current) =>
              current.phase === 'loading-model' ? { ...current, progress: percent } : current,
            );
          },
          onEmbedding: () => {
            if (seq !== requestSeq) return;
            setState((current) =>
              current.phase === 'loading-model' || current.phase === 'embedding'
                ? { ...current, phase: 'embedding', progress: null }
                : current,
            );
          },
        },
      );
      if (seq !== requestSeq) return;
      modelLoaded = true;
      const ranking = rankSimilarEvents(pool.items, vectors, seed.id);
      setState({
        phase: 'ready',
        seed,
        matches: ranking.matches,
        totalMatches: ranking.totalMatches,
        searched: pool.items.length,
        eligibleTotal: pool.eligibleTotal,
      });
    } catch (error) {
      if (seq !== requestSeq) return;
      modelLoaded = false;
      const message = error instanceof Error ? error.message : String(error);
      setState({ phase: 'error', seed, message: message.slice(0, 240) });
    }
  };

  return { state, start, clear, reset };
}
