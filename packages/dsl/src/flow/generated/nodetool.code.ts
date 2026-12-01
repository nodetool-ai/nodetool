// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode, streamNode } from "../guest-core.js";

// Code — nodetool.code.Code
export type CodeInputs = {
  /** JavaScript code to execute. Dynamic inputs arrive on the `inputs` object. APIs: fetch(url, options), workspace.read/write/list/readBytes/writeBytes/stat/mkdir/remove/copy/move/root, workspace.stat(path) returns {exists, size, isDirectory, isFile, isSymlink, modifiedMs, createdMs, accessedMs}, nodetool.secrets.get(name) (throws when unset; limited to the names in `secrets` when that is set), getSecret(name), sleep(ms), progress(percent, message), crypto.randomUUID/getRandomValues/digest/hmac, format.number/date/relativeTime/list, media.bytes(ref)/media.text(ref, {encoding})/media.info(ref) to read a document, image, audio or video input, and media.toDocument/toImage/toAudio/toVideo(bytes, {mimeType, filename}) to build one to return, toBase64/fromBase64/toHex/fromHex. Libraries — CSV, HTML, XML, XLSX, YAML, zip, dates, diffs — are sandbox packages: `import` one at the top and the host resolves it against the installed packs. console.log/warn/error/info appear on the node log as they run. Await fetch, sleep, workspace, getSecret, format, media, an imported package's calls, and crypto.digest/hmac; the rest are synchronous. Concurrent calls run in parallel: use Promise.all or parallelMap(items, fn, concurrency) to fan out fetches. The `nodetool` object model exposes platform tools (nodetool.workflows, nodetool.assets, …) where the host carries them — nodetool.capabilities() reports live namespaces; elsewhere a method throws naming its missing tool. A persistent `state` object survives across streaming invocations. Outputs: `await emit(name, value)` streams one value to output handle `name` right away and can be called any number of times; `await output(name, value)` records that handle's final value, delivered as one bag when the body ends. `return` is control flow only — the returned value carries no outputs. Inputs: `for await (const item of stream(name))` reads a connected handle as values arrive, `stream.any()` yields [handle, value] across all handles in arrival order, `stream.first(name)` takes one value (undefined at end of stream), and `stream.open(name)` says whether more can still arrive. A body using any of them runs once for the whole stream — waiting on input does not spend the timeout — and `inputs.*` then carries only the values configured on the node. A body that never mentions `stream` runs once per incoming item, as before. Deprecated: a body that calls neither emit nor output still runs the old contract, where a returned object's keys become output handles and yield(value) streams. */
  code?: string;
  /** Secret names this code may read, e.g. ["NOTION_API_KEY"]. nodetool.secrets.get(name) and getSecret(name) refuse every other name, so a node that talks to one service cannot read the credentials of another. Empty means unscoped — the whole secret store, which is what a node written before scopes existed still gets. */
  secrets?: string[];
  /** Which JS script version this node's body was copied from, as {"id": "<script id>", "version": <n>}. Linking materializes the pinned version: its code, secrets and timeout become the node's own, so editing the script does not silently change this workflow and a run needs no script storage. "Update to latest" re-copies and re-pins. Empty means the node was never linked. */
  script?: Record<string, unknown>;
  /** Max seconds before execution is aborted (0 = no limit). */
  timeout?: number;
  /** Megabytes of response body a single fetch() may read before it is aborted. */
  max_response_mb?: number;
  /** Permit fetch() to reach localhost and private IP ranges. Off by default — sandboxed code is untrusted, so the SSRF guard is the norm. Turn it on only for a node that has to reach a service on this machine or network. */
  allow_local_network?: boolean;
  /** Let workspace.* reach any path the process can, with ~ expanded, instead of being confined to the workspace. Off by default — host mode can read credential files. Turn it on only for a node that has to work outside the workspace. */
  allow_host_filesystem?: boolean;
};

export interface CodeOutputs {
  [name: string]: any;
}

/**
 * Execute vanilla JavaScript in a sandboxed environment. APIs: fetch(), workspace.read/write/list/readBytes/writeBytes/stat/mkdir/remove/copy/move/root(), getSecret(), sleep(), progress(), crypto.digest/hmac/randomUUID/getRandomValues, format.number/date/relativeTime/list, media.bytes/text/info to read a document, image, audio or video input and media.toDocument/toImage/toAudio/toVideo to return one, toBase64/fromBase64/toHex/fromHex, parallelMap, plus the `nodetool` object model (workflows, assets, jobs, …) backed by platform tools on server hosts — nodetool.capabilities() reports what is live. Tool-backed calls can spend money (media generation, workflow runs) and reach the web; each tool applies its own permission gating. Dynamic inputs arrive on the `inputs` object; outputs leave through await emit(name, value) to stream a value now and await output(name, value) to set a handle's final value. The return value carries no outputs. A body that calls stream(name), stream.any(), stream.first(name) or stream.open(name) runs once and reads its connected inputs as they arrive, instead of once per item.
 * code, javascript, script, function, dynamic, custom, logic, parse, transform, convert, format, compute, calculate, filter, map, merge, extract, json, csv, text, string, math, pdf, document, read document, image bytes, audio, video, file, media
 */
export function code(inputs: CodeInputs): Promise<CodeOutputs> {
  return callNode<CodeOutputs>("nodetool.code.Code", inputs);
}

code.stream = function (inputs: CodeInputs): AsyncIterable<Partial<CodeOutputs>> {
  return streamNode<Partial<CodeOutputs>>("nodetool.code.Code", inputs);
};
