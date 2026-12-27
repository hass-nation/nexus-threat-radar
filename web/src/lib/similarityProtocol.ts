// Message types shared by the similarity worker and its main-thread client.

export interface SimilarityWorkerRequest {
  type: 'embed';
  requestId: number;
  texts: string[];
}

export type SimilarityWorkerResponse =
  | { type: 'progress'; requestId: number; progress: number }
  | { type: 'embedding'; requestId: number }
  | { type: 'result'; requestId: number; vectors: number[][] }
  | { type: 'error'; requestId: number; message: string };
