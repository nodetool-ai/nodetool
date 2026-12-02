#!/usr/bin/env node

import { spawn } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import {
  getWorkspaceDependencies,
  getWorkspaceDir,
  websocketWorkspaces,
  electronWorkspaces,
  guestWorkspaces,
} from "./websocket-workspaces.mjs";
import { buildStampPath } from "./build-typescript-workspace.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(scriptDir, "..");
const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";

function run(command, args) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, {
      cwd: rootDir,
      stdio: "inherit",
      shell: process.platform === "win32",
    });

    child.on("error", rejectRun);
    child.on("exit", (code) => {
      if (code === 0) {
        resolveRun();
        return;
      }

      rejectRun(new Error(`${command} ${args.join(" ")} exited with code ${code ?? "unknown"}`));
    });
  });
}

function getNewestMtimeMs(pathname) {
  if (!existsSync(pathname)) {
    return 0;
  }

  const stats = statSync(pathname);
  let newest = stats.mtimeMs;

  if (!stats.isDirectory()) {
    return newest;
  }

  for (const entry of readdirSync(pathname, { withFileTypes: true })) {
    if (entry.name === "dist" || entry.name === "node_modules") {
      continue;
    }

    const childPath = resolve(pathname, entry.name);
    newest = Math.max(newest, getNewestMtimeMs(childPath));
  }

  return newest;
}

/** A test file, which several workspaces exclude from their build tsconfig. */
function isTestSource(relativeSourcePath) {
  const segments = relativeSourcePath.split(/[\\/]/);
  return (
    segments.includes("__tests__") ||
    /\.test\.[cm]?tsx?$/.test(segments[segments.length - 1])
  );
}

function emittedPathForSource(relativeSourcePath) {
  if (
    relativeSourcePath.endsWith(".d.ts") ||
    relativeSourcePath.endsWith(".d.mts") ||
    relativeSourcePath.endsWith(".d.cts")
  ) {
    // Ambient/source declarations participate in type checking but TypeScript
    // does not copy them to outDir.
    return null;
  }
  if (isTestSource(relativeSourcePath)) {
    // `packages/compute` and `packages/sandbox-compiler` exclude their tests
    // from the build, so nothing is ever emitted for them. Demanding an output
    // made those workspaces permanently stale — they rebuilt on every
    // `electron:dev` start. No consumer imports a test file, so a missing one
    // cannot leave anyone importing a module that is no longer emitted.
    return null;
  }
  if (relativeSourcePath.endsWith(".mts")) {
    return `${relativeSourcePath.slice(0, -4)}.mjs`;
  }
  if (relativeSourcePath.endsWith(".cts")) {
    return `${relativeSourcePath.slice(0, -4)}.cjs`;
  }
  if (relativeSourcePath.endsWith(".tsx")) {
    return `${relativeSourcePath.slice(0, -4)}.js`;
  }
  if (relativeSourcePath.endsWith(".ts")) {
    return `${relativeSourcePath.slice(0, -3)}.js`;
  }
  return null;
}

function hasMissingSourceOutput(srcDir, distDir, currentDir = srcDir) {
  if (!existsSync(currentDir)) {
    return false;
  }

  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    const sourcePath = resolve(currentDir, entry.name);
    if (entry.isDirectory()) {
      if (hasMissingSourceOutput(srcDir, distDir, sourcePath)) {
        return true;
      }
      continue;
    }

    const relativeSourcePath = sourcePath.slice(srcDir.length + 1);
    const relativeOutputPath = emittedPathForSource(relativeSourcePath);
    if (relativeOutputPath === null) {
      continue;
    }

    if (!existsSync(resolve(distDir, relativeOutputPath))) {
      return true;
    }
  }

  return false;
}

function isWorkspaceStale(workspaceName) {
  const workspaceDir = getWorkspaceDir(workspaceName);
  const srcDir = resolve(workspaceDir, "src");
  const distDir = resolve(workspaceDir, "dist");
  const stampPath = buildStampPath(workspaceDir);

  if (!existsSync(distDir) || !existsSync(stampPath)) {
    return true;
  }

  // A renamed or deleted export leaves consumers importing a compiled file
  // that is no longer emitted, which no timestamp reveals.
  if (hasMissingSourceOutput(srcDir, distDir)) {
    return true;
  }

  // Compare against the build stamp, never against the emitted files:
  // `tsc --build` decides by content, so a source whose mtime moved without
  // its bytes changing is never re-emitted and would look stale forever.
  const sourceMtime = Math.max(
    getNewestMtimeMs(srcDir),
    getNewestMtimeMs(resolve(workspaceDir, "package.json")),
    getNewestMtimeMs(resolve(workspaceDir, "tsconfig.json"))
  );

  return sourceMtime > statSync(stampPath).mtimeMs;
}

const workspaces = process.argv.includes("--electron")
  ? electronWorkspaces
  : process.argv.includes("--guest")
    ? guestWorkspaces
    : websocketWorkspaces;
const directStaleWorkspaces = workspaces.filter(isWorkspaceStale);

const dependentsByWorkspace = new Map(
  workspaces.map((workspace) => [workspace, []])
);

for (const workspace of workspaces) {
  for (const dependency of getWorkspaceDependencies(workspace)) {
    dependentsByWorkspace.get(dependency)?.push(workspace);
  }
}

const affectedWorkspaces = new Set(directStaleWorkspaces);
const workspacesToVisit = [...directStaleWorkspaces];

while (workspacesToVisit.length > 0) {
  const workspace = workspacesToVisit.shift();

  for (const dependent of dependentsByWorkspace.get(workspace) ?? []) {
    if (affectedWorkspaces.has(dependent)) {
      continue;
    }

    affectedWorkspaces.add(dependent);
    workspacesToVisit.push(dependent);
  }
}

const staleWorkspaces = workspaces.filter((workspace) => affectedWorkspaces.has(workspace));

if (staleWorkspaces.length === 0) {
  console.log("All selected workspaces are up to date.");
  process.exit(0);
}

if (directStaleWorkspaces.length > 0 && staleWorkspaces.length > directStaleWorkspaces.length) {
  const downstreamDependents = staleWorkspaces.filter((workspace) => !directStaleWorkspaces.includes(workspace));
  console.log(`Including downstream dependents: ${downstreamDependents.join(", ")}`);
}

console.log(`Building stale workspaces: ${staleWorkspaces.join(", ")}`);

for (const workspace of staleWorkspaces) {
  await run(npmCommand, ["run", "build", "--workspace", workspace]);
}
