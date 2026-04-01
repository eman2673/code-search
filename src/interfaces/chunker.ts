import type { Chunk } from "./types.js";

export interface Chunker {
  chunk(content: string, filePath: string): Promise<Chunk[]>;
  readonly supportedExtensions: string[];
}
