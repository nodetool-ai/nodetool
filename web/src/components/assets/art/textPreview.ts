/** The start of a text file, laid out as the lines of a small page. */
import { languageFromAsset, previewKind } from "../../../utils/assetLanguage";
import { readTextStart } from "../../../utils/readTextStart";

interface TextAsset {
  id: string;
  name?: string | null;
  content_type?: string | null;
  get_url?: string | null;
}

export type TokenKind = "key" | "string" | "number" | "comment" | "plain";
export interface Token {
  kind: TokenKind;
  text: string;
}
export interface ProseLine {
  text: string;
  heading: boolean;
}

export type TextPreview =
  | { kind: "prose"; lines: ProseLine[] }
  | { kind: "code"; lines: Token[][] }
  | { kind: "table"; rows: string[][] };

/** More than a page shows at its tallest crop. */
export const PAGE_LINES = 16;
/** Characters that fit across the page, by text size. */
const PROSE_CHARS = 25;
const HEADING_CHARS = 17;
const CODE_CHARS = 26;
const TABLE_COLUMNS = 3;

const wrap = (text: string, width: number): string[] => {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    if (line && line.length + word.length + 1 > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  return line ? [...lines, line] : lines;
};

/** Wrapped lines of plain text or Markdown, without the Markdown marks. */
export const proseLines = (text: string): ProseLine[] => {
  const lines: ProseLine[] = [];
  for (const raw of text.split("\n")) {
    const trimmed = raw.trim();
    const mark = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    const content = (mark?.[2] ?? trimmed)
      .replace(/^[-*]\s+/, "• ")
      .replace(/\*\*|__|`/g, "");
    if (!/[\p{L}\p{N}]/u.test(content)) {
      continue;
    }
    const heading = mark !== null;
    for (const line of wrap(content, heading ? HEADING_CHARS : PROSE_CHARS)) {
      lines.push({ text: line, heading });
      if (lines.length === PAGE_LINES) {
        return lines;
      }
    }
  }
  return lines;
};

/**
 * Break JSON that was saved on one line, so its shape shows. The text is only
 * the start of the file, so it cannot be parsed.
 */
export const spreadJson = (text: string): string => {
  let out = "";
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      out += char;
      if (char === "\\") {
        out += text[++i] ?? "";
      } else if (char === '"') {
        quoted = false;
      }
    } else if (char === '"') {
      quoted = true;
      out += char;
    } else if (char === "{" || char === "[") {
      depth++;
      out += `${char}\n${" ".repeat(depth)}`;
    } else if (char === "}" || char === "]") {
      depth = Math.max(0, depth - 1);
      out += `\n${" ".repeat(depth)}${char}`;
    } else if (char === ",") {
      out += `,\n${" ".repeat(depth)}`;
    } else {
      out += char;
    }
  }
  return out;
};

const TOKENS =
  /(?<key>"(?:[^"\\]|\\.)*"\s*:)|(?<string>"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?)|(?<comment>\/\/.*|#.*)|(?<number>\b(?:\d[\d.]*|true|false|null)\b)/g;

/** One line of code as coloured runs. */
export const tokenize = (line: string): Token[] => {
  const tokens: Token[] = [];
  let end = 0;
  for (const match of line.matchAll(TOKENS)) {
    if (match.index > end) {
      tokens.push({ kind: "plain", text: line.slice(end, match.index) });
    }
    const kind = (["key", "string", "comment", "number"] as const).find(
      (name) => match.groups?.[name] !== undefined
    );
    tokens.push({ kind: kind ?? "plain", text: match[0] });
    end = match.index + match[0].length;
  }
  if (end < line.length) {
    tokens.push({ kind: "plain", text: line.slice(end) });
  }
  return tokens;
};

const codeLines = (text: string, json: boolean): Token[][] => {
  const oneLine = json && !text.trim().includes("\n");
  return (oneLine ? spreadJson(text) : text)
    .split("\n")
    .filter((line) => line.trim())
    .slice(0, PAGE_LINES)
    .map((line) =>
      tokenize(line.replace(/\t| {2}/g, " ").trimEnd().slice(0, CODE_CHARS))
    );
};

/** Read a file and lay it out. Null when it holds nothing to show. */
export const readTextPreview = async (
  asset: TextAsset,
  signal: AbortSignal
): Promise<TextPreview | null> => {
  const text = await readTextStart(asset, signal);
  switch (previewKind(asset)) {
    case "csv": {
      const { csvDelimiterFor, parseCsvToDataframe } = await import(
        "../../../utils/csvDataframe"
      );
      const { columns, data } = parseCsvToDataframe(
        text,
        csvDelimiterFor(asset.name ?? "")
      );
      const rows = [
        (columns ?? []).map((column) => column.name),
        ...(data ?? []).slice(0, PAGE_LINES).map((row) => row.map(String))
      ].map((row) => row.slice(0, TABLE_COLUMNS));
      return text.trim() ? { kind: "table", rows } : null;
    }
    case "code": {
      const lines = codeLines(text, languageFromAsset(asset) === "json");
      return lines.length > 0 ? { kind: "code", lines } : null;
    }
    default: {
      const lines = proseLines(text);
      return lines.length > 0 ? { kind: "prose", lines } : null;
    }
  }
};
