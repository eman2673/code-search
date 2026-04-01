import { z } from "zod";
import type { EmbeddingProvider } from "../interfaces/embedding-provider.js";
import type { VectorStore } from "../interfaces/vector-store.js";
import type { Indexer } from "../indexer/indexer.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import path from "node:path";

export function registerTools(
  server: McpServer,
  embedding: EmbeddingProvider,
  store: VectorStore,
  indexer: Indexer,
): void {
  server.tool(
    "search",
    "Search indexed codebase using semantic similarity",
    {
      query: z.string().describe("Natural language search query"),
      repo_path: z.string().describe("Absolute path to the git repository"),
      limit: z.number().optional().default(10).describe("Max results to return"),
      language: z.string().optional().describe("Filter by language: typescript, javascript, bash, markdown"),
      file_path: z.string().optional().describe("Filter by file path prefix"),
      symbol_type: z.string().optional().describe("Filter by symbol type: function, class, interface, const, type, section"),
      exported: z.boolean().optional().describe("Filter by exported status"),
    },
    async ({ query, repo_path, limit, language, file_path, symbol_type, exported }) => {
      const collection = collectionName(repo_path);
      const [queryVector] = await embedding.embed([query]);

      const filters = {
        ...(language && { language }),
        ...(file_path && { file_path }),
        ...(symbol_type && { symbol_type }),
        ...(exported !== undefined && { exported }),
      };

      const results = await store.search(
        collection,
        queryVector,
        limit,
        Object.keys(filters).length > 0 ? filters : undefined,
      );

      if (results.length === 0) {
        return {
          content: [{ type: "text" as const, text: "No results found." }],
        };
      }

      const text = results
        .map((r, i) => {
          const m = r.chunk.metadata;
          return [
            `### ${i + 1}. ${m.symbol_name} (${m.symbol_type})`,
            `**File:** ${m.file_path}:${m.start_line}-${m.end_line}`,
            `**Score:** ${r.score.toFixed(4)} | **Language:** ${m.language} | **Exported:** ${m.exported}`,
            m.jsdoc ? `**JSDoc:**\n${m.jsdoc}` : "",
            "```",
            r.chunk.content,
            "```",
          ]
            .filter(Boolean)
            .join("\n");
        })
        .join("\n\n---\n\n");

      return { content: [{ type: "text" as const, text }] };
    },
  );

  server.tool(
    "index",
    "Index a git repository for semantic code search",
    {
      repo_path: z.string().describe("Absolute path to the git repository"),
      full: z.boolean().optional().default(false).describe("Force full re-index instead of incremental"),
    },
    async ({ repo_path, full }) => {
      const result = await indexer.index(repo_path, full);

      const text = [
        `Indexing complete.`,
        `- **Mode:** ${result.incremental ? "incremental" : "full"}`,
        `- **Files processed:** ${result.filesProcessed}`,
        `- **Total chunks:** ${result.totalChunks}`,
        `- **Commit:** ${result.commitHash.slice(0, 8)}`,
        `- **Duration:** ${result.durationMs}ms`,
      ].join("\n");

      return { content: [{ type: "text" as const, text }] };
    },
  );

  server.tool(
    "status",
    "Get index status for a repository",
    {
      repo_path: z.string().describe("Absolute path to the git repository"),
    },
    async ({ repo_path }) => {
      const collection = collectionName(repo_path);

      try {
        const meta = await store.getMeta(collection);

        if (!meta) {
          return {
            content: [
              { type: "text" as const, text: "No index found for this repository. Run the `index` tool first." },
            ],
          };
        }

        const text = [
          `**Index status for** ${repo_path}`,
          `- **Last indexed commit:** ${meta.commit_hash.slice(0, 8)}`,
          `- **Total chunks:** ${meta.total_chunks}`,
          `- **Indexed at:** ${meta.indexed_at}`,
          `- **Languages:** ${Object.entries(meta.languages).map(([k, v]) => `${k}: ${v}`).join(", ")}`,
        ].join("\n");

        return { content: [{ type: "text" as const, text }] };
      } catch {
        return {
          content: [
            { type: "text" as const, text: "No index found for this repository. Run the `index` tool first." },
          ],
        };
      }
    },
  );
}

function collectionName(repoPath: string): string {
  return path.basename(repoPath).toLowerCase().replace(/[^a-z0-9]/g, "_");
}
