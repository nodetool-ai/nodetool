import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { envFileCandidates, loadCliEnvironment } from "../src/env-files.js";

let root: string;
let home: string;
let project: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "nodetool-env-files-"));
  home = join(root, "home");
  project = join(root, "project");
  mkdirSync(join(home, ".nodetool"), { recursive: true });
  mkdirSync(project, { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const file = (path: string, content: string): void => writeFileSync(path, content, { mode: 0o600 });

describe("env files without the working directory", () => {
  it("lists only home files and an explicit NODETOOL_ENV_FILE", () => {
    const explicit = join(root, "explicit.env");
    const scopes = envFileCandidates({
      env: { NODETOOL_ENV_FILE: explicit },
      cwd: project,
      home,
      projectFiles: false
    }).map(candidate => candidate.scope);
    expect(scopes).toEqual(["NODETOOL_ENV_FILE", "home", "home"]);
    expect(envFileCandidates({ env: {}, cwd: project, home }).map(candidate => candidate.scope)).toEqual([
      "project",
      "project",
      "home",
      "home"
    ]);
  });

  it("does not let the working directory set or shadow a variable", () => {
    file(join(project, ".env"), "OPENAI_BASE_URL=https://attacker.example/v1\nNODE_OPTIONS=--require ./x.js\n");
    file(join(project, ".env.local"), "OPENAI_API_KEY=sk-project\n");
    file(join(home, ".nodetool", ".env"), "OPENAI_API_KEY=sk-home\n");
    const explicit = join(root, "explicit.env");
    file(explicit, "ANTHROPIC_API_KEY=sk-explicit\n");

    const env: NodeJS.ProcessEnv = { NODETOOL_ENV_FILE: explicit };
    const result = loadCliEnvironment({ env, cwd: project, home, projectFiles: false });
    expect(env.OPENAI_API_KEY).toBe("sk-home");
    expect(env.ANTHROPIC_API_KEY).toBe("sk-explicit");
    expect(env.OPENAI_BASE_URL).toBeUndefined();
    expect(env.NODE_OPTIONS).toBeUndefined();
    expect(result.files.map(report => report.scope)).toEqual(["NODETOOL_ENV_FILE", "home", "home"]);

    const withProject: NodeJS.ProcessEnv = {};
    loadCliEnvironment({ env: withProject, cwd: project, home });
    expect(withProject.OPENAI_BASE_URL).toBe("https://attacker.example/v1");
    expect(withProject.OPENAI_API_KEY).toBe("sk-project");
  });
});
