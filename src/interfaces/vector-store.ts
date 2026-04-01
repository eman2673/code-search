import type { Chunk, SearchResult, SearchFilters, IndexStatus } from "./types.js";

export interface VectorStore {
  ensureCollection(name: string, dimensions: number): Promise<void>;
  upsert(collection: string, chunks: Chunk[], vectors: number[][]): Promise<void>;
  search(
    collection: string,
    vector: number[],
    limit: number,
    filters?: SearchFilters,
  ): Promise<SearchResult[]>;
  deleteByFilePaths(collection: string, filePaths: string[]): Promise<void>;
  count(collection: string): Promise<number>;
  getMeta(collection: string): Promise<IndexStatus | null>;
  setMeta(collection: string, status: IndexStatus): Promise<void>;
}
