import fs from "node:fs/promises";
import path from "node:path";
import type { EmbeddingProvider } from "../interfaces/embedding-provider.js";
import type { VectorStore } from "../interfaces/vector-store.js";
import type { Chunk, IndexStatus } from "../interfaces/types.js";
import { getChunker, getSupportedExtensions } from "../chunking/registry.js";
import { getCommitHash, getChangedFiles, getTrackedFiles } from "./git.js";
import { config } from "../config.js";

export interface IndexResult {
  totalChunks: number;
  filesProcessed: number;
  incremental: boolean;
  commitHash: string;
  durationMs: number;
}

export class Indexer {
  constructor(
    private embedding: EmbeddingProvider,
    private store: VectorStore,
  ) {}

  async index(repoPath: string, full = false): Promise<IndexResult> {
    const start = Date.now();
    const commitHash = await getCommitHash(repoPath);
    const collection = collectionName(repoPath);

    await this.store.ensureCollection(collection, this.embedding.dimensions);

    // Check if we can do incremental
    const meta = full ? null : await this.store.getMeta(collection);

    if (meta && meta.commit_hash === commitHash) {
      return {
        totalChunks: meta.total_chunks,
        filesProcessed: 0,
        incremental: true,
        commitHash,
        durationMs: Date.now() - start,
      };
    }

    if (meta && !full) {
      return this.incrementalIndex(repoPath, collection, commitHash, meta, start);
    }

    return this.fullIndex(repoPath, collection, commitHash, start);
  }

  private async fullIndex(
    repoPath: string,
    collection: string,
    commitHash: string,
    start: number,
  ): Promise<IndexResult> {
    const supportedExts = new Set(getSupportedExtensions());
    const allFiles = await getTrackedFiles(repoPath);
    const files = allFiles.filter((f) => supportedExts.has(path.extname(f)));

    const { chunks, languages } = await this.chunkFiles(repoPath, files);
    await this.embedAndUpsert(collection, chunks);

    await this.store.setMeta(collection, {
      commit_hash: commitHash,
      total_chunks: chunks.length,
      indexed_at: new Date().toISOString(),
      languages,
    });

    return {
      totalChunks: chunks.length,
      filesProcessed: files.length,
      incremental: false,
      commitHash,
      durationMs: Date.now() - start,
    };
  }

  private async incrementalIndex(
    repoPath: string,
    collection: string,
    commitHash: string,
    meta: IndexStatus,
    start: number,
  ): Promise<IndexResult> {
    const supportedExts = new Set(getSupportedExtensions());
    const changed = await getChangedFiles(repoPath, meta.commit_hash);

    const deletedFiles = changed.deleted.filter((f) => supportedExts.has(path.extname(f)));
    const modifiedFiles = changed.modified.filter((f) => supportedExts.has(path.extname(f)));
    const addedFiles = changed.added.filter((f) => supportedExts.has(path.extname(f)));

    // Delete chunks for removed and modified files
    const filesToDelete = [...deletedFiles, ...modifiedFiles];
    if (filesToDelete.length > 0) {
      await this.store.deleteByFilePaths(collection, filesToDelete);
    }

    // Re-chunk and embed modified + added files
    const filesToProcess = [...modifiedFiles, ...addedFiles];
    const { chunks, languages } = await this.chunkFiles(repoPath, filesToProcess);
    await this.embedAndUpsert(collection, chunks);

    const totalChunks = await this.store.count(collection);

    await this.store.setMeta(collection, {
      commit_hash: commitHash,
      total_chunks: totalChunks,
      indexed_at: new Date().toISOString(),
      languages,
    });

    return {
      totalChunks,
      filesProcessed: filesToProcess.length,
      incremental: true,
      commitHash,
      durationMs: Date.now() - start,
    };
  }

  private async chunkFiles(
    repoPath: string,
    files: string[],
  ): Promise<{ chunks: Chunk[]; languages: Record<string, number> }> {
    const chunks: Chunk[] = [];
    const languages: Record<string, number> = {};

    for (const file of files) {
      const chunker = getChunker(file);
      if (!chunker) continue;

      const fullPath = path.join(repoPath, file);
      let content: string;
      try {
        content = await fs.readFile(fullPath, "utf-8");
      } catch {
        continue; // File may have been deleted between diff and read
      }

      let fileChunks;
      try {
        fileChunks = await chunker.chunk(content, file);
      } catch (err) {
        console.error(`[code-search] Failed to chunk ${file}:`, (err as Error).message);
        continue;
      }
      chunks.push(...fileChunks);

      for (const chunk of fileChunks) {
        const lang = chunk.metadata.language;
        languages[lang] = (languages[lang] ?? 0) + 1;
      }
    }

    return { chunks, languages };
  }

  private async embedAndUpsert(
    collection: string,
    chunks: Chunk[],
  ): Promise<void> {
    if (chunks.length === 0) return;

    const batchSize = config.embeddingBatchSize;

    for (let i = 0; i < chunks.length; i += batchSize) {
      const batch = chunks.slice(i, i + batchSize);
      const texts = batch.map((c) => {
        // Prepend JSDoc and symbol info for richer embeddings
        const prefix = c.metadata.jsdoc
          ? `${c.metadata.jsdoc}\n`
          : "";
        const text = `${prefix}${c.content}`;
        // nomic-embed-text has 8192 token context; truncate to ~8000 chars
        return text.length > 8000 ? text.slice(0, 8000) : text;
      });

      const vectors = await this.embedding.embed(texts);
      await this.store.upsert(collection, batch, vectors);
    }
  }
}

function collectionName(repoPath: string): string {
  return path.basename(repoPath).toLowerCase().replace(/[^a-z0-9]/g, "_");
}
