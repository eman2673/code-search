import type { EmbeddingProvider } from "../interfaces/embedding-provider.js";
import { config } from "../config.js";

interface OllamaEmbedResponse {
  embeddings: number[][];
}

export class OllamaEmbedding implements EmbeddingProvider {
  readonly modelName: string;
  readonly dimensions: number;
  private readonly baseUrl: string;
  private readonly batchSize: number;

  constructor(
    baseUrl = config.ollamaUrl,
    modelName = config.ollamaModel,
    dimensions = 768,
    batchSize = config.embeddingBatchSize,
  ) {
    this.baseUrl = baseUrl;
    this.modelName = modelName;
    this.dimensions = dimensions;
    this.batchSize = batchSize;
  }

  async embed(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];

    const results: number[][] = [];

    for (let i = 0; i < texts.length; i += this.batchSize) {
      const batch = texts.slice(i, i + this.batchSize);
      const batchResults = await this.embedBatch(batch);
      results.push(...batchResults);
    }

    return results;
  }

  private async embedBatch(texts: string[]): Promise<number[][]> {
    const response = await fetch(`${this.baseUrl}/api/embed`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: this.modelName, input: texts }),
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(
        `Ollama embed failed (${response.status}): ${body}`,
      );
    }

    const data = (await response.json()) as OllamaEmbedResponse;
    return data.embeddings;
  }
}
