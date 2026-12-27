/// <reference lib="webworker" />
// Web Worker that runs the local embedding model with Transformers.js.
// Titles stay in this worker; only the model file is downloaded from Hugging
// Face. The ONNX Runtime Web files are bundled with the site.

import type { FeatureExtractionPipeline } from '@huggingface/transformers';
import { SIMILARITY_MODEL_ID } from '../lib/similarity';
import type {
  SimilarityWorkerRequest,
  SimilarityWorkerResponse,
} from '../lib/similarityProtocol';
// Vite emits these pinned runtime files as hashed assets served from this site.
import runtimeFactoryUrl from '../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.mjs?url';
import runtimeWasmUrl from '../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm?url';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const MAX_VECTOR_CACHE = 1000;
const vectorCache = new Map<string, number[]>();
let pipelinePromise: Promise<FeatureExtractionPipeline> | null = null;
let loadRequestId: number | null = null;

function post(message: SimilarityWorkerResponse): void {
  scope.postMessage(message);
}

function loadPipeline(requestId: number): Promise<FeatureExtractionPipeline> {
  if (!pipelinePromise) {
    loadRequestId = requestId;
    const loadingRequestId = requestId;
    pipelinePromise = (async () => {
      const { env, pipeline, LogLevel } = await import('@huggingface/transformers');
      env.logLevel = LogLevel.ERROR;
      env.allowLocalModels = false;
      env.allowRemoteModels = true;
      env.useBrowserCache = true;
      const onnxWasm = env.backends.onnx.wasm;
      if (onnxWasm) {
        onnxWasm.wasmPaths = { mjs: runtimeFactoryUrl, wasm: runtimeWasmUrl };
      }
      const extractor = await pipeline('feature-extraction', SIMILARITY_MODEL_ID, {
        dtype: 'q8',
        device: 'wasm',
        progress_callback: (info) => {
          // progress_total covers all model files; per-file progress can move
          // backwards when the next file starts, so it is not shown.
          if (info.status === 'progress_total' && typeof info.progress === 'number') {
            post({
              type: 'progress',
              requestId: loadRequestId ?? loadingRequestId,
              progress: info.progress,
            });
          }
        },
      });
      return extractor;
    })().catch((error: unknown) => {
      pipelinePromise = null;
      loadRequestId = null;
      throw error;
    });
  }
  return pipelinePromise;
}

function cacheVector(text: string, vector: number[]): void {
  if (vectorCache.size >= MAX_VECTOR_CACHE) {
    const oldest = vectorCache.keys().next().value;
    if (oldest !== undefined) vectorCache.delete(oldest);
  }
  vectorCache.set(text, vector);
}

async function handleEmbed(request: SimilarityWorkerRequest): Promise<void> {
  try {
    const extractor = await loadPipeline(request.requestId);
    post({ type: 'embedding', requestId: request.requestId });
    const vectors: number[][] = [];
    for (const raw of request.texts) {
      const text = typeof raw === 'string' ? raw.trim() : '';
      if (!text) {
        post({
          type: 'error',
          requestId: request.requestId,
          message: 'A row title is empty',
        });
        return;
      }
      let vector = vectorCache.get(text);
      if (!vector) {
        const output = await extractor(text, { pooling: 'mean', normalize: true });
        vector = Array.from(output.data as Float32Array);
        cacheVector(text, vector);
      }
      vectors.push(vector);
    }
    post({ type: 'result', requestId: request.requestId, vectors });
  } catch (error) {
    post({
      type: 'error',
      requestId: request.requestId,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

scope.addEventListener('message', (event: MessageEvent<SimilarityWorkerRequest>) => {
  const data = event.data;
  if (!data || data.type !== 'embed' || typeof data.requestId !== 'number' || !Array.isArray(data.texts)) {
    return;
  }
  void handleEmbed(data);
});
