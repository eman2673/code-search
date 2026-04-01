import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { OllamaEmbedding } from "./embedding/ollama.js";
import { QdrantStore } from "./store/qdrant.js";
import { Indexer } from "./indexer/indexer.js";
import { registerTools } from "./mcp/tools.js";

const embedding = new OllamaEmbedding();
const store = new QdrantStore();
const indexer = new Indexer(embedding, store);

const server = new McpServer({
  name: "code-search",
  version: "0.1.0",
});

registerTools(server, embedding, store, indexer);

const transport = new StdioServerTransport();
await server.connect(transport);
