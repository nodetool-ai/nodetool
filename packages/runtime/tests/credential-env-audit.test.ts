/**
 * Node and agent-tool code must not read a provider credential from
 * `process.env` directly.
 *
 * On the cloud profile a user's provider credentials come only from their own
 * saved secrets (see `mayUseServerCredential` in `@nodetool-ai/config`). A
 * node that falls back to `process.env.OPENAI_API_KEY` spends the operator's
 * key for every user who saved none. `readCredentialEnv` is the one read that
 * applies the gate, so this scans `packages/*-nodes/src` and
 * `packages/agents/src/tools` and fails on any other read of the environment
 * that could yield a credential:
 *
 * - a literal read of a credential-shaped name,
 * - a read by a computed name,
 * - `process.env` passed or aliased as a whole.
 *
 * The last two cannot be judged by a pattern, so each reviewed site is listed
 * below with its reason.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  ".."
);
const PACKAGES = path.join(REPO_ROOT, "packages");

/** Reviewed reads by a computed name, keyed by file. */
const REVIEWED_COMPUTED_READS: Record<string, string> = {
  "packages/blender-nodes/src/runner.ts":
    "Copies the fixed ALLOWED_ENV_KEYS list into the Blender child environment.",
  "packages/manimgx-nodes/src/run-manimgx.ts":
    "Reads the two profile variables through named constants."
};

/** Reviewed uses of `process.env` as a whole, keyed by file. */
const REVIEWED_WHOLE_ENV: Record<string, string> = {
  "packages/manimgx-nodes/src/run-manimgx.ts":
    "childEnv copies an allowlist of names and prefixes to the ManimGX child.",
  "packages/agents/src/tools/serp-providers/index.ts":
    "hostCliSearchAvailable reads only the profile variables.",
  "packages/agents/src/tools/external-mcp-tools.ts":
    "inheritedChildEnv removes every credential-shaped name before use."
};

export interface CredentialEnvRead {
  file: string;
  line: number;
  kind: "literal" | "computed" | "whole";
  text: string;
}

const CREDENTIAL_NAME = /KEY|TOKEN|SECRET|PASSWORD|LOGIN|CREDENTIAL/;
const LITERAL_READ = /process\.env(?:\.([A-Za-z_][\w]*)|\[\s*["'`]([^"'`]+)["'`]\s*\])/g;
const COMPUTED_READ = /process\.env\[\s*(?!["'`])/;
const WHOLE_ENV = /process\.env(?![.[\w])/;

/** Every direct environment read in `source` that could yield a credential. */
export function scanCredentialEnvReads(
  file: string,
  source: string
): CredentialEnvRead[] {
  const found: CredentialEnvRead[] = [];
  const lines = source.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const text = lines[index];
    const trimmed = text.trimStart();
    // Comments describe reads. They are not reads.
    if (
      trimmed.startsWith("*") ||
      trimmed.startsWith("//") ||
      trimmed.startsWith("/*")
    ) {
      continue;
    }
    const at = { file, line: index + 1, text: trimmed };
    LITERAL_READ.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = LITERAL_READ.exec(text)) !== null) {
      const name = match[1] ?? match[2];
      if (CREDENTIAL_NAME.test(name.toUpperCase())) {
        found.push({ ...at, kind: "literal" });
      }
    }
    if (COMPUTED_READ.test(text)) {
      found.push({ ...at, kind: "computed" });
    }
    if (WHOLE_ENV.test(text)) {
      found.push({ ...at, kind: "whole" });
    }
  }
  return found;
}

function walk(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir)) {
    if (
      entry === "node_modules" ||
      entry === "dist" ||
      entry === "__tests__"
    ) {
      continue;
    }
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      walk(full, out);
    } else if (
      /\.tsx?$/.test(entry) &&
      !entry.endsWith(".d.ts") &&
      !/\.test\.tsx?$/.test(entry)
    ) {
      out.push(full);
    }
  }
}

/** Source files of every `*-nodes` package and of the agent tools. */
function auditedFiles(): string[] {
  const out: string[] = [];
  for (const pkg of readdirSync(PACKAGES)) {
    if (!pkg.endsWith("-nodes")) {
      continue;
    }
    const src = path.join(PACKAGES, pkg, "src");
    try {
      if (statSync(src).isDirectory()) {
        walk(src, out);
      }
    } catch {
      // A package directory without src/ has no code to scan.
    }
  }
  walk(path.join(PACKAGES, "agents", "src", "tools"), out);
  return out;
}

const relative = (file: string): string =>
  path.relative(REPO_ROOT, file).split(path.sep).join("/");

const files = auditedFiles();
const reads = files.flatMap((file) =>
  scanCredentialEnvReads(relative(file), readFileSync(file, "utf8"))
);
const describeRead = (read: CredentialEnvRead): string =>
  `${read.file}:${read.line} ${read.text}`;

describe("credential env audit", () => {
  it("scans the node packages and the agent tools", () => {
    // The positive control. A walk that finds nothing passes every check below.
    expect(files.length).toBeGreaterThan(200);
    expect(files.some((file) => relative(file).startsWith("packages/llm-nodes/src/"))).toBe(true);
    expect(files.some((file) => relative(file).startsWith("packages/agents/src/tools/"))).toBe(true);
    const gated = files.filter((file) =>
      /(?<![.\w$])readCredentialEnv\(/.test(readFileSync(file, "utf8"))
    );
    expect(gated.length).toBeGreaterThan(5);
  });

  it("detects each kind of direct read", () => {
    const planted = [
      "const a = secrets.OPENAI_API_KEY || process.env.OPENAI_API_KEY;",
      'const b = process.env["HF_TOKEN"];',
      "const c = process.env[key];",
      "const { FAL_API_KEY } = process.env;",
      "// process.env.OPENAI_API_KEY in a comment",
      "const port = process.env.PORT;",
      'const d = readCredentialEnv("OPENAI_API_KEY");'
    ].join("\n");
    expect(
      scanCredentialEnvReads("planted.ts", planted).map(
        (read) => `${read.line}:${read.kind}`
      )
    ).toEqual(["1:literal", "2:literal", "3:computed", "4:whole"]);
  });

  it("finds no literal credential read", () => {
    expect(
      reads.filter((read) => read.kind === "literal").map(describeRead)
    ).toEqual([]);
  });

  it("finds computed reads only in reviewed files", () => {
    const computed = reads.filter((read) => read.kind === "computed");
    expect(
      computed
        .filter((read) => !(read.file in REVIEWED_COMPUTED_READS))
        .map(describeRead)
    ).toEqual([]);
    expect(
      Object.keys(REVIEWED_COMPUTED_READS).filter(
        (file) => !computed.some((read) => read.file === file)
      )
    ).toEqual([]);
  });

  it("finds whole-environment uses only in reviewed files", () => {
    const whole = reads.filter((read) => read.kind === "whole");
    expect(
      whole
        .filter((read) => !(read.file in REVIEWED_WHOLE_ENV))
        .map(describeRead)
    ).toEqual([]);
    expect(
      Object.keys(REVIEWED_WHOLE_ENV).filter(
        (file) => !whole.some((read) => read.file === file)
      )
    ).toEqual([]);
  });
});
