import { createHash } from "node:crypto";
import type { Chunker } from "../interfaces/chunker.js";
import type { Chunk } from "../interfaces/types.js";

const HEADING_RE = /^(#{1,6})\s+(.+)$/;

export class MarkdownChunker implements Chunker {
  readonly supportedExtensions = [".md", ".mdx"];

  async chunk(content: string, filePath: string): Promise<Chunk[]> {
    const lines = content.split("\n");
    const chunks: Chunk[] = [];

    let currentHeading = "(preamble)";
    let sectionStartLine = 1;
    let sectionLines: string[] = [];

    for (let i = 0; i < lines.length; i++) {
      const match = lines[i].match(HEADING_RE);

      if (match) {
        // Flush previous section
        if (sectionLines.length > 0) {
          const text = sectionLines.join("\n").trim();
          if (text.length > 0) {
            chunks.push(makeMarkdownChunk(
              filePath,
              currentHeading,
              sectionStartLine,
              sectionStartLine + sectionLines.length - 1,
              text,
            ));
          }
        }

        currentHeading = match[2];
        sectionStartLine = i + 1; // 1-indexed
        sectionLines = [lines[i]];
      } else {
        sectionLines.push(lines[i]);
      }
    }

    // Flush final section
    if (sectionLines.length > 0) {
      const text = sectionLines.join("\n").trim();
      if (text.length > 0) {
        chunks.push(makeMarkdownChunk(
          filePath,
          currentHeading,
          sectionStartLine,
          sectionStartLine + sectionLines.length - 1,
          text,
        ));
      }
    }

    return chunks;
  }
}

function makeMarkdownChunk(
  filePath: string,
  heading: string,
  startLine: number,
  endLine: number,
  content: string,
): Chunk {
  const id = createHash("sha256")
    .update(`${filePath}:${startLine}:${endLine}`)
    .digest("hex");

  return {
    id,
    content,
    metadata: {
      file_path: filePath,
      language: "markdown",
      symbol_name: heading,
      symbol_type: "section",
      exported: false,
      jsdoc: "",
      start_line: startLine,
      end_line: endLine,
    },
  };
}
