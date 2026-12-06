import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const stdioModule = fileURLToPath(new URL("../src/lean/stdio.ts", import.meta.url));
const SIZE = 1_000_000;

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "nodetool-cli-stdio-"));
  // A command that prints a large report and exits at once, as every
  // `--json` action does.
  await writeFile(join(dir, "report.mjs"), [
    "const { blockPipedStdio } = await import(process.argv[2]);",
    "if (process.argv[3] === 'block') blockPipedStdio();",
    `process.stdout.write('x'.repeat(${SIZE}));`,
    "process.exit(0);"
  ].join("\n"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Bytes a reader that starts late receives through a pipe. */
function pipedBytes(mode: "block" | "none"): number {
  const script = join(dir, "report.mjs");
  const result = spawnSync("bash", ["-c", `"${process.execPath}" "${script}" "${stdioModule}" ${mode} | (sleep 0.3; wc -c)`], { encoding: "utf8" });
  expect(result.status).toBe(0);
  return Number(result.stdout.trim());
}

describe.skipIf(process.platform === "win32")("blockPipedStdio", () => {
  it("reproduces the cut-off report without it", () => {
    expect(pipedBytes("none")).toBeLessThan(SIZE);
  });

  it("delivers a report past the pipe buffer before process.exit", () => {
    expect(pipedBytes("block")).toBe(SIZE);
  });
});
