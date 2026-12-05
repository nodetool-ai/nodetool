import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const cli = fileURLToPath(new URL("../dist/nodetool.js", import.meta.url));
let directory: string;
let workflow: string;
let env: NodeJS.ProcessEnv;

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), "nodetool-run-params-"));
  workflow = join(directory, "flow.json");
  writeFileSync(workflow, JSON.stringify({
    name: "Params",
    params: { topic: "from-file" },
    graph: {
      nodes: [
        { id: "topic", type: "nodetool.input.StringInput", properties: { name: "topic", value: "unused" } },
        { id: "result", type: "nodetool.output.Output", properties: { name: "out" } }
      ],
      edges: [{ source: "topic", sourceHandle: "output", target: "result", targetHandle: "value" }]
    }
  }));
  env = { ...process.env, HOME: directory, USERPROFILE: directory, DB_PATH: join(directory, "db.sqlite"), DATABASE_URL: "", LOG_LEVEL: "ERROR", NODETOOL_TRACE_FILE: "", NODETOOL_TRACE_STDOUT: "", OTEL_EXPORTER_OTLP_ENDPOINT: "" };
});
afterAll(() => { rmSync(directory, { recursive: true, force: true }); });

function run(params: string): unknown {
  const stdout = execFileSync(process.execPath, [cli, "workflows", "run", workflow, "--params", params, "--json"], { env, encoding: "utf8", timeout: 60_000 });
  return (JSON.parse(stdout) as { outputs: unknown }).outputs;
}

describe("workflows run <file> --params", () => {
  it("lets a --params key override the file's params", () => {
    expect(run('{"topic":"from-flag"}')).toEqual({ out: ["from-flag"] });
  }, 60_000);

  it("uses the file's params for keys --params leaves out", () => {
    expect(run("{}")).toEqual({ out: ["from-file"] });
  }, 60_000);
});
