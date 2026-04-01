import { QdrantClient } from "@qdrant/js-client-rest";
import type { VectorStore } from "../interfaces/vector-store.js";
import type {
  Chunk,
  ChunkMetadata,
  SearchResult,
  SearchFilters,
  IndexStatus,
} from "../interfaces/types.js";
import { config } from "../config.js";
import { createHash } from "node:crypto";

const META_POINT_ID = 0;
const UPSERT_BATCH_SIZE = 100;

export class QdrantStore implements VectorStore {
  private client: QdrantClient;

  constructor(url = config.qdrantUrl) {
    this.client = new QdrantClient({ url });
  }

  async ensureCollection(name: string, dimensions: number): Promise<void> {
    const { exists } = await this.client.collectionExists(name);
    if (exists) return;

    await this.client.createCollection(name, {
      vectors: { size: dimensions, distance: "Cosine" },
    });

    // Create payload indexes for filtered search
    await Promise.all([
      this.client.createPayloadIndex(name, {
        field_name: "file_path",
        field_schema: "keyword",
      }),
      this.client.createPayloadIndex(name, {
        field_name: "language",
        field_schema: "keyword",
      }),
      this.client.createPayloadIndex(name, {
        field_name: "symbol_type",
        field_schema: "keyword",
      }),
      this.client.createPayloadIndex(name, {
        field_name: "exported",
        field_schema: "bool",
      }),
      this.client.createPayloadIndex(name, {
        field_name: "__meta",
        field_schema: "bool",
      }),
    ]);
  }

  async upsert(
    collection: string,
    chunks: Chunk[],
    vectors: number[][],
  ): Promise<void> {
    for (let i = 0; i < chunks.length; i += UPSERT_BATCH_SIZE) {
      const batchChunks = chunks.slice(i, i + UPSERT_BATCH_SIZE);
      const batchVectors = vectors.slice(i, i + UPSERT_BATCH_SIZE);

      const points = batchChunks.map((chunk, j) => ({
        id: chunkIdToPointId(chunk.id),
        vector: batchVectors[j],
        payload: {
          ...chunk.metadata,
          content: chunk.content,
          chunk_id: chunk.id,
          __meta: false,
        },
      }));

      await this.client.upsert(collection, { wait: true, points });
    }
  }

  async search(
    collection: string,
    vector: number[],
    limit: number,
    filters?: SearchFilters,
  ): Promise<SearchResult[]> {
    const must: Array<Record<string, unknown>> = [
      { key: "__meta", match: { value: false } },
    ];

    if (filters?.language) {
      must.push({ key: "language", match: { value: filters.language } });
    }
    if (filters?.file_path) {
      must.push({ key: "file_path", match: { value: filters.file_path } });
    }
    if (filters?.symbol_type) {
      must.push({ key: "symbol_type", match: { value: filters.symbol_type } });
    }
    if (filters?.exported !== undefined) {
      must.push({ key: "exported", match: { value: filters.exported } });
    }

    const results = await this.client.search(collection, {
      vector,
      limit,
      with_payload: true,
      filter: { must },
    });

    return results.map((point) => {
      const payload = point.payload as Record<string, unknown>;
      return {
        chunk: {
          id: payload.chunk_id as string,
          content: payload.content as string,
          metadata: {
            file_path: payload.file_path,
            language: payload.language,
            symbol_name: payload.symbol_name,
            symbol_type: payload.symbol_type,
            exported: payload.exported,
            jsdoc: payload.jsdoc,
            start_line: payload.start_line,
            end_line: payload.end_line,
          } as ChunkMetadata,
        },
        score: point.score,
      };
    });
  }

  async deleteByFilePaths(
    collection: string,
    filePaths: string[],
  ): Promise<void> {
    if (filePaths.length === 0) return;

    await this.client.delete(collection, {
      wait: true,
      filter: {
        must: [
          {
            key: "file_path",
            match: { any: filePaths },
          },
        ],
      },
    });
  }

  async count(collection: string): Promise<number> {
    const result = await this.client.count(collection, {
      exact: true,
      filter: { must: [{ key: "__meta", match: { value: false } }] },
    });
    return result.count;
  }

  async getMeta(collection: string): Promise<IndexStatus | null> {
    try {
      const points = await this.client.retrieve(collection, {
        ids: [META_POINT_ID],
        with_payload: true,
      });

      if (points.length === 0) return null;

      const payload = points[0].payload as Record<string, unknown>;
      if (!payload?.__meta) return null;

      return {
        commit_hash: payload.commit_hash as string,
        total_chunks: payload.total_chunks as number,
        indexed_at: payload.indexed_at as string,
        languages: payload.languages as Record<string, number>,
      };
    } catch {
      return null;
    }
  }

  async setMeta(collection: string, status: IndexStatus): Promise<void> {
    // Upsert a zero vector as the sentinel meta point
    const dimensions = (
      await this.client.getCollection(collection)
    ).config.params.vectors;

    const size =
      typeof dimensions === "object" && "size" in dimensions
        ? (dimensions.size as number)
        : 768;

    await this.client.upsert(collection, {
      wait: true,
      points: [
        {
          id: META_POINT_ID,
          vector: new Array(size).fill(0),
          payload: { __meta: true, ...status },
        },
      ],
    });
  }
}

function chunkIdToPointId(chunkId: string): string {
  // Use the hex hash directly as a UUID-like string ID
  // Qdrant accepts string point IDs in UUID format
  const hash = createHash("sha256").update(chunkId).digest("hex");
  // Format as UUID: 8-4-4-4-12
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    hash.slice(12, 16),
    hash.slice(16, 20),
    hash.slice(20, 32),
  ].join("-");
}
