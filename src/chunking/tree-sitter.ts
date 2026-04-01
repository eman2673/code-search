import Parser from "web-tree-sitter";
import { createRequire } from "node:module";
import path from "node:path";
import { createHash } from "node:crypto";
import type { Chunker } from "../interfaces/chunker.js";
import type { Chunk, ChunkMetadata } from "../interfaces/types.js";

type SyntaxNode = Parser.SyntaxNode;
type Language = Parser.Language;

const require = createRequire(import.meta.url);

const LARGE_CLASS_THRESHOLD = 80;

const EXT_TO_LANG: Record<string, { wasmFile: string; language: ChunkMetadata["language"] }> = {
  ".ts": { wasmFile: "tree-sitter-typescript.wasm", language: "typescript" },
  ".tsx": { wasmFile: "tree-sitter-tsx.wasm", language: "typescript" },
  ".js": { wasmFile: "tree-sitter-javascript.wasm", language: "javascript" },
  ".jsx": { wasmFile: "tree-sitter-javascript.wasm", language: "javascript" },
  // Bash WASM grammar is incompatible with current web-tree-sitter version
  // TODO: re-enable when tree-sitter-wasms updates bash grammar
  // ".sh": { wasmFile: "tree-sitter-bash.wasm", language: "bash" },
  // ".bash": { wasmFile: "tree-sitter-bash.wasm", language: "bash" },
};

// Cached state
let initialized = false;
const languageCache = new Map<string, Language>();
let cachedParser: Parser | null = null;

async function ensureInit(): Promise<void> {
  if (initialized) return;
  const wasmPath = path.join(
    path.dirname(require.resolve("web-tree-sitter/package.json")),
    "tree-sitter.wasm",
  );
  await Parser.init({
    locateFile: () => wasmPath,
  });
  cachedParser = new Parser();
  initialized = true;
}

function getParser(): Parser {
  return cachedParser!;
}

async function getLanguage(wasmFile: string): Promise<Language> {
  const cached = languageCache.get(wasmFile);
  if (cached) return cached;

  const wasmPath = path.join(
    path.dirname(require.resolve("tree-sitter-wasms/package.json")),
    "out",
    wasmFile,
  );
  const lang = await Parser.Language.load(wasmPath);
  languageCache.set(wasmFile, lang);
  return lang;
}

// Node types we extract as chunks
const TS_JS_CHUNK_TYPES = new Set([
  "function_declaration",
  "method_definition",
  "class_declaration",
  "interface_declaration",
  "type_alias_declaration",
  "lexical_declaration",
  "export_statement",
]);

const BASH_CHUNK_TYPES = new Set(["function_definition"]);

export class TreeSitterChunker implements Chunker {
  readonly supportedExtensions = [".ts", ".tsx", ".js", ".jsx"];

  async chunk(content: string, filePath: string): Promise<Chunk[]> {
    const ext = path.extname(filePath);
    const langConfig = EXT_TO_LANG[ext];
    if (!langConfig) return [];

    await ensureInit();
    const language = await getLanguage(langConfig.wasmFile);
    const parser = getParser();

    parser.setLanguage(language);
    const tree = parser.parse(content);
    if (!tree) return [];

    const chunks: Chunk[] = [];
    const isBash = langConfig.language === "bash";
    const chunkTypes = isBash ? BASH_CHUNK_TYPES : TS_JS_CHUNK_TYPES;

    this.walk(tree.rootNode, chunkTypes, langConfig.language, filePath, content, chunks);

    tree.delete();

    return chunks;
  }

  private walk(
    node: SyntaxNode,
    chunkTypes: Set<string>,
    language: ChunkMetadata["language"],
    filePath: string,
    source: string,
    chunks: Chunk[],
  ): void {
    if (chunkTypes.has(node.type)) {
      const extracted = this.extractNode(node, language, filePath, source);
      if (extracted) {
        chunks.push(...extracted);
        return; // Don't recurse into already-extracted nodes
      }
    }

    for (const child of node.children) {
      this.walk(child, chunkTypes, language, filePath, source, chunks);
    }
  }

  private extractNode(
    node: SyntaxNode,
    language: ChunkMetadata["language"],
    filePath: string,
    source: string,
  ): Chunk[] | null {
    // For export statements, extract the inner declaration
    if (node.type === "export_statement") {
      const declaration = node.childForFieldName("declaration");
      if (declaration && declaration.type !== "lexical_declaration") {
        return this.extractNode(declaration, language, filePath, source);
      }
      // For exported lexical_declarations, handle below with the export wrapper
      if (declaration?.type === "lexical_declaration") {
        return this.extractLexicalDeclaration(declaration, true, language, filePath, source, node);
      }
      return null;
    }

    // For standalone lexical declarations (not inside export)
    if (node.type === "lexical_declaration") {
      return this.extractLexicalDeclaration(node, false, language, filePath, source, node);
    }

    // For large classes, split into header + individual methods
    if (node.type === "class_declaration") {
      const lines = node.endPosition.row - node.startPosition.row + 1;
      if (lines > LARGE_CLASS_THRESHOLD) {
        return this.splitClass(node, language, filePath, source);
      }
    }

    const symbolName = this.getSymbolName(node);
    if (!symbolName) return null;

    const symbolType = this.nodeTypeToSymbolType(node.type);
    if (!symbolType) return null;

    const exported = this.isExported(node);
    const jsdoc = this.getJsDoc(node);
    const startLine = node.startPosition.row + 1;
    const endLine = node.endPosition.row + 1;

    return [
      makeChunk(filePath, startLine, endLine, {
        file_path: filePath,
        language,
        symbol_name: symbolName,
        symbol_type: symbolType,
        exported,
        jsdoc,
        start_line: startLine,
        end_line: endLine,
      }, node.text),
    ];
  }

  private extractLexicalDeclaration(
    node: SyntaxNode,
    exported: boolean,
    language: ChunkMetadata["language"],
    filePath: string,
    source: string,
    outerNode: SyntaxNode,
  ): Chunk[] | null {
    // Get the first declarator to find the name
    const declarator = node.namedChildren.find(
      (c: SyntaxNode) => c.type === "variable_declarator",
    );
    if (!declarator) return null;

    const nameNode = declarator.childForFieldName("name");
    if (!nameNode) return null;

    const startLine = outerNode.startPosition.row + 1;
    const endLine = outerNode.endPosition.row + 1;
    const jsdoc = this.getJsDoc(outerNode);

    return [
      makeChunk(filePath, startLine, endLine, {
        file_path: filePath,
        language,
        symbol_name: nameNode.text,
        symbol_type: "const",
        exported,
        jsdoc,
        start_line: startLine,
        end_line: endLine,
      }, outerNode.text),
    ];
  }

  private splitClass(
    node: SyntaxNode,
    language: ChunkMetadata["language"],
    filePath: string,
    source: string,
  ): Chunk[] {
    const chunks: Chunk[] = [];
    const className = this.getSymbolName(node) ?? "Anonymous";
    const exported = this.isExported(node);
    const jsdoc = this.getJsDoc(node);

    // Find the class body
    const body = node.childForFieldName("body");
    if (!body) return [];

    // Emit class header (everything before first method)
    const methods = body.namedChildren.filter((c: SyntaxNode) => c.type === "method_definition");

    if (methods.length > 0) {
      const headerEnd = methods[0].startPosition.row;
      const headerStartLine = node.startPosition.row + 1;
      const headerEndLine = headerEnd; // line before first method
      if (headerEndLine >= headerStartLine) {
        const headerText = source
          .split("\n")
          .slice(headerStartLine - 1, headerEndLine)
          .join("\n");
        chunks.push(
          makeChunk(filePath, headerStartLine, headerEndLine, {
            file_path: filePath,
            language,
            symbol_name: className,
            symbol_type: "class",
            exported,
            jsdoc,
            start_line: headerStartLine,
            end_line: headerEndLine,
          }, headerText),
        );
      }
    }

    // Emit each method as its own chunk
    for (const method of methods) {
      const methodName = this.getSymbolName(method);
      if (!methodName) continue;

      const methodJsdoc = this.getJsDoc(method);
      const startLine = method.startPosition.row + 1;
      const endLine = method.endPosition.row + 1;

      chunks.push(
        makeChunk(filePath, startLine, endLine, {
          file_path: filePath,
          language,
          symbol_name: `${className}.${methodName}`,
          symbol_type: "function",
          exported,
          jsdoc: methodJsdoc,
          start_line: startLine,
          end_line: endLine,
        }, method.text),
      );
    }

    return chunks;
  }

  private getSymbolName(node: SyntaxNode): string | null {
    const nameNode = node.childForFieldName("name");
    return nameNode?.text ?? null;
  }

  private nodeTypeToSymbolType(type: string): ChunkMetadata["symbol_type"] | null {
    switch (type) {
      case "function_declaration":
      case "method_definition":
      case "function_definition":
        return "function";
      case "class_declaration":
        return "class";
      case "interface_declaration":
        return "interface";
      case "type_alias_declaration":
        return "type";
      case "lexical_declaration":
        return "const";
      default:
        return null;
    }
  }

  private isExported(node: SyntaxNode): boolean {
    const parent = node.parent;
    if (!parent) return false;
    return parent.type === "export_statement";
  }

  private getJsDoc(node: SyntaxNode): string {
    const prev = node.previousSibling;
    if (!prev) return "";
    if (prev.type === "comment" && prev.text.startsWith("/**")) {
      return prev.text;
    }
    return "";
  }
}

function makeChunk(
  filePath: string,
  startLine: number,
  endLine: number,
  metadata: ChunkMetadata,
  content: string,
): Chunk {
  const id = createHash("sha256")
    .update(`${filePath}:${startLine}:${endLine}`)
    .digest("hex");
  return { id, content, metadata };
}
