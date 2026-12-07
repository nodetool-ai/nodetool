/**
 * The server-call ratchet of `npm run lint:native` (decision D7 of the
 * native Services work). Native code reaches a NodeTool server or the
 * provider sidecar through the host's Services
 * (native/app-host/include/nodetool/app_host/services.h), not through
 * `serverSaveTarget()`, `requestFeatureTarget()`, `featureTargetIfReady()`
 * or a `SessionRpcClient` of its own.
 *
 * ALLOWED lists the files that did so when the check landed. A file outside
 * the list that does so fails the check. The list only shrinks: a listed file
 * that no longer does so fails the check too, so the change that migrates it
 * also removes its entry.
 *
 * Comments and string literals do not count. The declaring and defining files
 * of the three functions count as callers, so their entries go with the
 * functions.
 *
 *   node scripts/native-server-ratchet.mjs
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Each pattern finds one way to reach the server. They run on code with comments and strings removed. */
export const SERVER_CALL_PATTERNS = [
  { name: "serverSaveTarget()", pattern: /\bserverSaveTarget\s*\(/g },
  { name: "requestFeatureTarget()", pattern: /\brequestFeatureTarget\s*\(/g },
  { name: "featureTargetIfReady()", pattern: /\bfeatureTargetIfReady\s*\(/g },
  // `SessionRpcClient client(…)` or `{…}`. `class SessionRpcClient final {` is the class, not an object.
  { name: "SessionRpcClient construction", pattern: /\bSessionRpcClient\s+(?!final\b)[A-Za-z_]\w*\s*[({]/g },
  // `nt::server::SessionRpcClient(…)`, a temporary. `SessionRpcClient::SessionRpcClient(` defines a constructor.
  { name: "SessionRpcClient construction", pattern: /\b(?:(?!SessionRpcClient::)\w+::)+SessionRpcClient\s*[({]/g },
  { name: "SessionRpcClient construction", pattern: /\bmake_(?:unique|shared)\s*<\s*(?:\w+::)*SessionRpcClient\s*>/g },
  { name: "SessionRpcClient construction", pattern: /\bnew\s+(?:\w+::)*SessionRpcClient\b/g },
  // An optional that the file fills with emplace().
  { name: "SessionRpcClient construction", pattern: /\boptional\s*<\s*(?:\w+::)*SessionRpcClient\s*>/g }
];

/** The files that reached the server directly when the check landed. Remove an entry when its file is migrated. */
export const ALLOWED = [
  "native/timeline/src/activity/ActivityController.cpp",
  "native/timeline/src/activity/local/LocalActivity.cpp",
  "native/timeline/src/activity/local/LocalActivityStore.cpp",
  "native/timeline/src/ai/GenerationController.cpp",
  "native/timeline/src/ai/catalog/EntityReferenceController.cpp",
  "native/timeline/src/ai/tst_workflowcost.cpp",
  "native/timeline/src/aiassist/AssistController.cpp",
  "native/timeline/src/aiassist/AssistantSession.cpp",
  "native/timeline/src/aiassist/CandidatePreview.cpp",
  "native/timeline/src/aiassist/ProductionReview.cpp",
  "native/timeline/src/aiassist/ShotWorkflow.cpp",
  "native/timeline/src/aiassist/tst_voicingduration.cpp",
  "native/timeline/src/app/Preferences/Preferences.cpp",
  "native/timeline/src/app/UploadAssetCli.cpp",
  "native/timeline/src/assets/AssetBrowser.cpp",
  "native/timeline/src/assets/AssetImportCli.cpp",
  "native/timeline/src/assets/ClipMediaResolver.cpp",
  "native/timeline/src/assets/tst_assetbrowser.cpp",
  "native/timeline/src/edit/sourceEdit/SourceMonitor.cpp",
  "native/timeline/src/entities/EntityLibrary.cpp",
  "native/timeline/src/entities/tst_entitylibrary.cpp",
  "native/timeline/src/export/FrameExporter.cpp",
  "native/timeline/src/export/tst_frameexport.cpp",
  "native/timeline/src/interchange/PremiereTransfer.cpp",
  "native/timeline/src/main.cpp",
  "native/timeline/src/music/MusicBounce.cpp",
  "native/timeline/src/music/MusicCleanup.cpp",
  "native/timeline/src/music/MusicCleanupActions.cpp",
  "native/timeline/src/music/MusicSetup.cpp",
  "native/timeline/src/projectfiles/TimelineProjectFiles.cpp",
  "native/timeline/src/projectfiles/tst_projectfiles.cpp",
  "native/timeline/src/providersettings/TimelineProviderSource.cpp",
  "native/timeline/src/reference/ReferenceController.cpp",
  "native/timeline/src/remix/clip/RemixBackend.cpp",
  "native/timeline/src/server/GenerationTarget.cpp",
  "native/timeline/src/server/SaveCli.cpp",
  "native/timeline/src/server/ServerSource.cpp",
  "native/timeline/src/server/ServerSource.h",
  "native/timeline/src/server/TimelineList/TimelineDocumentCheck.cpp",
  "native/timeline/src/server/TimelineList/TimelineDocumentController.cpp",
  "native/timeline/src/server/TimelineList/TimelineListCheck.cpp",
  "native/timeline/src/server/TimelineList/TimelineSession.cpp",
  "native/timeline/src/server/TimelineList/tst_timelinelistsource.cpp",
  "native/timeline/src/server/TimelineMediaHost.cpp",
  "native/timeline/src/server/projectfolder/ProjectFolderState.cpp",
  "native/timeline/src/server/tst_timeline_host.cpp"
];

const SOURCE_EXT = new Set([".c", ".cc", ".cpp", ".cxx", ".h", ".hh", ".hpp", ".hxx", ".mm"]);
const EXCLUDED = /(?:^|\/)(?:third_party|build[^/]*|_deps)\//;

/**
 * The text with comments and string and character literals replaced by
 * spaces. Newlines stay, so line numbers stay. Handles raw strings and digit
 * separators.
 */
export function stripCommentsAndStrings(text) {
  const out = text.split(""); // UTF-16 code units, as text[i] indexes
  const blank = (from, to) => {
    for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " ";
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (c === "/" && next === "/") {
      const end = text.indexOf("\n", i);
      const stop = end === -1 ? text.length : end;
      blank(i, stop);
      i = stop;
    } else if (c === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end === -1 ? text.length : end + 2;
      blank(i, stop);
      i = stop;
    } else if (c === '"') {
      const raw = /(?:^|[^\w])(?:u8|u|U|L)?R$/.test(text.slice(Math.max(0, i - 3), i));
      let stop;
      if (raw) {
        const open = text.indexOf("(", i);
        const delimiter = text.slice(i + 1, open);
        const close = text.indexOf(`)${delimiter}"`, open);
        stop = close === -1 ? text.length : close + delimiter.length + 2;
      } else {
        stop = i + 1;
        while (stop < text.length && text[stop] !== '"' && text[stop] !== "\n") stop += text[stop] === "\\" ? 2 : 1;
        stop += 1;
      }
      blank(i + 1, stop - 1);
      i = stop;
    } else if (c === "'" && /^\d[\w.]*$/.test(text.slice(Math.max(0, i - 64), i).match(/[\w.]*$/)[0])) {
      i += 1; // a digit separator, as in 1'000 or 0xFF'FF
    } else if (c === "'") {
      let stop = i + 1;
      while (stop < text.length && text[stop] !== "'" && text[stop] !== "\n") stop += text[stop] === "\\" ? 2 : 1;
      blank(i + 1, stop);
      i = stop + 1;
    } else {
      i += 1;
    }
  }
  return out.join("");
}

/** Each place in a C or C++ source that reaches the server directly: `{ line, name }`. */
export function serverCallsIn(text) {
  const code = stripCommentsAndStrings(text);
  const found = [];
  for (const { name, pattern } of SERVER_CALL_PATTERNS) {
    for (const match of code.matchAll(pattern)) {
      found.push({ line: code.slice(0, match.index).split("\n").length, name });
    }
  }
  return found.sort((a, b) => a.line - b.line);
}

/** The native C and C++ sources the ratchet reads: tracked and untracked, not vendored or generated. */
export function isRatchetSource(file) {
  return file.startsWith("native/") && SOURCE_EXT.has(extname(file)) && !EXCLUDED.test(file);
}

/**
 * Checks the sources against the allowlist. `sources` maps a
 * repository-relative path to its text. Returns the calls outside the list,
 * the listed files with no call, and how many files were read.
 */
export function checkServerRatchet(sources, allowed = ALLOWED) {
  const listed = new Set(allowed);
  const violations = [];
  const calling = new Set();
  for (const [file, text] of sources) {
    const calls = serverCallsIn(text);
    if (calls.length === 0) continue;
    calling.add(file);
    if (!listed.has(file)) for (const call of calls) violations.push({ file, ...call });
  }
  const stale = allowed.filter((file) => !calling.has(file));
  return { inspected: sources.size, violations, stale };
}

/** The ratchet sources of the working tree under `root`, by repository-relative path. */
export function readRatchetSources(root) {
  const listing = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "native"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024
  });
  if (listing.status !== 0) throw new Error(`git ls-files failed: ${listing.stderr}`);
  const sources = new Map();
  for (const file of listing.stdout.split("\0")) {
    if (!isRatchetSource(file) || sources.has(file)) continue;
    const path = join(root, file);
    if (existsSync(path)) sources.set(file, readFileSync(path, "utf8"));
  }
  return sources;
}

/** Prints the result. True when the ratchet passes. */
export function reportServerRatchet(result, log) {
  const self = "scripts/native-server-ratchet.mjs";
  for (const v of result.violations) {
    log(`${v.file}:${v.line}: ${v.name} outside the server-call allowlist: use the host's Services (native/app-host/include/nodetool/app_host/services.h)`);
  }
  for (const file of result.stale) {
    log(`${file}: no longer reaches the server directly: remove it from ALLOWED in ${self}`);
  }
  if (result.inspected === 0) log("Server-call ratchet: no native source was read.");
  const ok = result.inspected > 0 && result.violations.length === 0 && result.stale.length === 0;
  log(
    `Server-call ratchet: ${result.inspected} native file(s) read, ${result.violations.length} call(s) outside the allowlist, ` +
      `${result.stale.length} stale allowlist entr${result.stale.length === 1 ? "y" : "ies"}.`
  );
  return ok;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(fileURLToPath(import.meta.url), "../..");
  process.exitCode = reportServerRatchet(checkServerRatchet(readRatchetSources(root)), (line) => console.log(line)) ? 0 : 1;
}
