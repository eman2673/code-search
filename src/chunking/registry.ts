import path from "node:path";
import type { Chunker } from "../interfaces/chunker.js";
import { TreeSitterChunker } from "./tree-sitter.js";
import { MarkdownChunker } from "./markdown.js";

const chunkerMap = new Map<string, Chunker>();
let registered = false;

function ensureRegistered(): void {
  if (registered) return;
  registered = true;

  const treeSitter = new TreeSitterChunker();
  for (const ext of treeSitter.supportedExtensions) {
    chunkerMap.set(ext, treeSitter);
  }

  const markdown = new MarkdownChunker();
  for (const ext of markdown.supportedExtensions) {
    chunkerMap.set(ext, markdown);
  }
}

export function getChunker(filePath: string): Chunker | undefined {
  ensureRegistered();
  const ext = path.extname(filePath);
  return chunkerMap.get(ext);
}

export function getSupportedExtensions(): string[] {
  ensureRegistered();
  return [...chunkerMap.keys()];
}
