export const config = {
  qdrantUrl: process.env.QDRANT_URL ?? "http://localhost:6333",
  ollamaUrl: process.env.OLLAMA_URL ?? "http://localhost:11434",
  ollamaModel: process.env.OLLAMA_MODEL ?? "nomic-embed-text",
  embeddingBatchSize: 64,
};
