/**
 * Entry point of the forked library indexer (D13).
 *
 * The server used to fork itself, and the child loaded every module the
 * server imports before it reached the indexer branch: about 390 MB of RSS
 * for a process that serves no requests. This entry loads only the indexer.
 * The flattened backend bundles it beside server.mjs as search-indexer.mjs.
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyRuntimeEnv,
  configureLogging,
  loadEnvironment
} from "@nodetool-ai/config";
import { reportElectronMainProcessType } from "./lib/electron-process-type.js";
import { runSearchIndexerProcess } from "./search-indexer.js";

reportElectronMainProcessType();
loadEnvironment(resolve(dirname(fileURLToPath(import.meta.url)), "../../.."));
process.env["NODETOOL_HOST"] ??= "source";
process.env["NODETOOL_SERVER_PROCESS"] = "1";
applyRuntimeEnv();
configureLogging();
await runSearchIndexerProcess();
