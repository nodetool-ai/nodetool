import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { beforeAll, expect } from "vitest";

if (!process.env.SECRETS_MASTER_KEY) {
  process.env.SECRETS_MASTER_KEY = randomBytes(32).toString("base64");
}

// Creating a project creates its folder, and Personal's folder is the managed
// default workspace. Keep both out of the real home and data directories.
const folders = mkdtempSync(join(tmpdir(), "nodetool-websocket-tests-"));
process.env.PROJECTS_DIR = join(folders, "projects");
process.env.NODETOOL_WORKSPACES_DIR = join(folders, "workspaces");
// Deleting a project moves its folder to the trash. On Linux that is the
// home trash under XDG_DATA_HOME, so point it away from the real one.
process.env.XDG_DATA_HOME = join(folders, "xdg-data");

// These suites replace the document models with stubs. A document save still
// runs in a transaction, so they need a database under it.
const STUBBED_DOCUMENT_SUITES = [
  "trpc-sketch-versions.test.ts",
  "trpc-sketch.test.ts",
  "trpc-timeline-coverage.test.ts",
  "trpc-timeline-versions.test.ts",
  "trpc-timeline.test.ts",
  "trpc-workflows.test.ts"
];

beforeAll(async () => {
  const suite = basename(expect.getState().testPath ?? "");
  if (!STUBBED_DOCUMENT_SUITES.includes(suite)) return;
  const { initTestDb } = await import("@nodetool-ai/models");
  initTestDb();
});
