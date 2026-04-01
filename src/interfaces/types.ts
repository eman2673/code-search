export interface ChunkMetadata {
  file_path: string;
  language: "typescript" | "javascript" | "bash" | "markdown";
  symbol_name: string;
  symbol_type: "function" | "class" | "interface" | "const" | "type" | "section";
  exported: boolean;
  jsdoc: string;
  start_line: number;
  end_line: number;
}

export interface Chunk {
  id: string;
  content: string;
  metadata: ChunkMetadata;
}

export interface SearchResult {
  chunk: Chunk;
  score: number;
}

export interface SearchFilters {
  language?: string;
  file_path?: string;
  symbol_type?: string;
  exported?: boolean;
}

export interface IndexStatus {
  commit_hash: string;
  total_chunks: number;
  indexed_at: string;
  languages: Record<string, number>;
}
