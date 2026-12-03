// Runs the checks and the benchmarks, and prints the result tables.
//   node bench.mjs <out-dir> [check|bench]
// The out dir holds host-r1, service.bin, lean.bin and fixture/ (README.md).
// Every benchmark step runs in a fresh process on a fresh copy of the fixture.
import { cpSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { timelineDocument } from "@nodetool-ai/protocol/api-schemas/timeline.js";
import { compileSchema } from "./compile-schema.mjs";

const out = resolve(process.argv[2]);
const mode = process.argv[3] ?? "bench";
const N = 25;
const source = join(out, "fixture");
const copyDir = join(out, "fixture-run");

function host(bundle, plan, native, env = {}) {
  rmSync(copyDir, { recursive: true, force: true });
  cpSync(source, copyDir, { recursive: true });
  const config = JSON.parse(readFileSync(join(copyDir, "fixture.json"), "utf8"));
  config.database = join(copyDir, "db", "nodetool.sqlite3");
  config.projectDir = join(copyDir, "project");
  writeFileSync(join(copyDir, "fixture.json"), JSON.stringify(config));
  writeFileSync(join(copyDir, "plan.json"), JSON.stringify(plan));
  const args = [plan ? "run" : "start", join(out, bundle), join(copyDir, "fixture.json"), ...(plan ? [join(copyDir, "plan.json")] : []), ...(native ? ["--native"] : [])];
  return { config, ...JSON.parse(execFileSync(join(out, "host-r1"), args, { maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, ...env } })) };
}
const request = (name) => join(source, name);
const quantile = (values, q) => {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.max(0, Math.ceil(s.length * q) - 1)];
};
const row = (label, values, unit = "ms") => console.log(`| ${label} | ${values.length} | ${quantile(values, 0.5).toFixed(1)} | ${quantile(values, 0.95).toFixed(1)} | ${unit} |`);
const header = (title) => console.log(`\n${title}\n| what | runs | median | p95 | unit |\n|---|---|---|---|---|`);
const okay = (results) => {
  const bad = results.filter((r) => r.error);
  if (bad.length) throw new Error(`${bad.length} calls failed: ${bad[0].error}`);
  return results;
};
function phases(results) {
  const by = new Map();
  for (const r of results) for (const [name, ms] of r.reply.phases) by.set(name, [...(by.get(name) ?? []), ms]);
  for (const [name, values] of by) row(`  ${name}`, values);
}

if (mode === "check") {
  const fail = [];
  const expect = (what, ok) => { console.log(ok ? "ok  " : "FAIL", what); if (!ok) fail.push(what); };
  // A fixed mutation id, so the same request twice is a replay.
  const replayFile = join(out, "save-replay.json");
  writeFileSync(replayFile, readFileSync(request("save.json"), "utf8").replace("$mutation", "f".repeat(32)).replace('"$base"', '"$stale"'));
  const r = host("service.bin", [
    { op: "updatedAt", text: "$id" }, { op: "save", textFile: request("save.json"), keepReply: true },
    { op: "save", textFile: request("save-fail.json") }, { op: "save", textFile: replayFile },
    { op: "save", textFile: request("save.json"), keepReply: true }
  ], true);
  const [, first, failed, stale, second] = r.results;
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(copyDir, "db", "nodetool.sqlite3"));
  const stored = db.prepare("select document, updated_at from timeline_sequences").get();
  const files = readdirSync(join(copyDir, "project", "Timelines"));
  const bytes = readFileSync(join(copyDir, "project", "Timelines", files[0]));
  expect("a save commits inside one transaction", first.reply?.insideTransaction === true && first.reply.insideAfter === false);
  expect("a throw inside the transaction rolls the row and the mutation back", /failInside/.test(failed.error) && db.prepare("select count(*) n from document_mutations").get().n === 2);
  expect("a wrong base is refused", /Conflict/.test(stale.error));
  expect("a later save still succeeds", second.reply?.updatedAt === stored.updated_at && JSON.parse(stored.document).clips[0].startMs === 1);
  expect("the project file is the stored document", second.reply?.fileHash === createHash("sha256").update(bytes).digest("hex"));
  expect("no partial file is left", files.length === 1);
  expect("the folder lock file exists and is free", (() => {
    const [name] = readdirSync(join(copyDir, "db", "nodetool.sqlite3.locks"));
    const lock = new DatabaseSync(join(copyDir, "db", "nodetool.sqlite3.locks", name));
    try { lock.exec("begin exclusive; rollback"); return true; } catch { return false; } finally { lock.close(); }
  })());
  db.close();
  process.exit(fail.length ? 1 : 0);
}

// The save of the current tree: 5 processes of N saves each, with memory
// after the last save, then the load with the compiled output check.
if (mode === "save") {
  const free = () => Number(/free percentage: (\d+)/.exec(execFileSync("memory_pressure", { encoding: "utf8" }))?.[1]);
  const runs = { default: {}, "gc 64 MB": { SPIKE_GC_THRESHOLD: String(64 << 20) } };
  const raw = {};
  for (const [variant, env] of Object.entries(runs)) {
    const all = [];
    header(`Save (T9), ${variant}: 5 processes x ${N} saves`);
    for (let p = 0; p < 5; p++) {
      const freeAt = free();
      const s = host("service.bin", [{ op: "save", textFile: request("save.json"), repeat: N, keepReply: true }], true, env);
      okay(s.results);
      all.push(...s.results);
      const a = s.after;
      console.log(`process ${p + 1}: free ${freeAt}%, after ${N} saves: JS malloc ${(a.jsMallocSize / 1e6).toFixed(1)} MB, JS used ${(a.jsMemoryUsed / 1e6).toFixed(1)} MB, malloc in use ${(a.mallocInUse / 1e6).toFixed(1)} MB, footprint ${(a.footprint / 1e6).toFixed(1)} MB`);
      raw[`${variant} ${p}`] = { freeAt, after: a, results: s.results.map((x) => ({ ms: x.ms, ack: x.reply.ackMs, total: x.reply.totalMs, phases: x.reply.phases })) };
    }
    row("call", all.map((x) => x.ms));
    row("ack", all.map((x) => x.reply.ackMs));
    row("total", all.map((x) => x.reply.totalMs));
    phases(all);
  }
  header("Load (T13), compiled output check, 5 processes");
  for (const [label, body] of [["compiled output check", '{"id":"$id","validate":true}'], ["no output check", '{"id":"$id","validate":false}']]) {
    const all = [];
    for (let p = 0; p < 5; p++) all.push(...okay(host("service.bin", [{ op: "load", text: body, repeat: N, spans: true }], true).results));
    row(`${label}: call`, all.map((x) => x.ms));
    phases(all);
  }
  writeFileSync(join(out, "save.json"), JSON.stringify(raw));
  process.exit(0);
}

const raw = { start: {}, steps: {}, save: {}, load: {} };
header("Guest start (one process per run)");
for (const bundle of ["service.bin", "lean.bin"]) {
  const runs = Array.from({ length: N }, () => host(bundle, null, true));
  raw.start[bundle] = runs;
  row(`${bundle} start`, runs.map((r) => r.startMs));
  row(`${bundle} of it, engine`, runs.map((r) => r.engineMs));
  row(`${bundle} of it, load`, runs.map((r) => r.loadMs));
  row(`${bundle} footprint added`, runs.map((r) => (r.footprint - r.footprintBefore) / 1e6), "MB");
  row(`${bundle} resident added`, runs.map((r) => (r.resident - r.residentBefore) / 1e6), "MB");
  row(`${bundle} live heap after open`, runs.map((r) => r.heapInUse / 1e6), "MB");
}

header("One step on the 5 MB document");
const text = readFileSync(request("document.json"), "utf8");
const timed = (fn) => { const t = performance.now(); fn(); return performance.now() - t; };
const names = ["JSON.parse", "JSON.stringify", "zod", "compiled"];
const r = host("lean.bin", [{ op: "holdDocument", textFile: request("document.json") }, { op: "step", text: '{"name":"compiled"}' }, ...names.map((name) => ({ op: "step", text: JSON.stringify({ name }), repeat: N, label: name, keepReply: true }))], true);
for (const name of names) {
  raw.steps[`quickjs ${name}`] = okay(r.results.filter((x) => x.label === name)).map((x) => Number(x.reply));
  row(`QuickJS ${name}`, raw.steps[`quickjs ${name}`]);
}
const compiled = compileSchema(timelineDocument);
const value = JSON.parse(text);
const node = { "JSON.parse": () => JSON.parse(text), "JSON.stringify": () => JSON.stringify(value), zod: () => timelineDocument.parse(value), compiled: () => compiled.parse(value) };
for (const name of names) {
  raw.steps[`node ${name}`] = Array.from({ length: N }, () => timed(node[name]));
  row(`Node ${name}`, raw.steps[`node ${name}`]);
}

header("Save (T9). ack = request text in, to COMMIT. total adds project file and reference set");
const saves = [
  ["service.bin, pure JavaScript hash and UTF-8", "service.bin", "save.json", false, 20],
  ["service.bin, native hash and UTF-8", "service.bin", "save.json", true, N],
  ["service.bin, native, with snapshot", "service.bin", "save-snapshot.json", true, 20],
  ["lean.bin, native, alternatives", "lean.bin", "save-alternative.json", true, N]
];
for (const [label, bundle, file, native, n] of saves) {
  const s = host(bundle, [{ op: "save", textFile: request(file), repeat: n, keepReply: true }], native);
  okay(s.results);
  raw.save[label] = s.results;
  row(`${label}: call`, s.results.map((x) => x.ms));
  row(`${label}: ack`, s.results.map((x) => x.reply.ackMs));
  row(`${label}: total`, s.results.map((x) => x.reply.totalMs));
  phases(s.results);
  row(`  footprint after`, [s.results.at(-1).footprint / 1e6], "MB");
}

header("Load (T13). call = host call to result text");
const loads = [
  ["service.bin, output Zod", "load", '{"id":"$id","validate":true}'],
  ["service.bin, no output Zod", "load", '{"id":"$id","validate":false}'],
  ["service.bin, stored text", "loadRaw", '{"id":"$id"}']
];
for (const [label, op, body] of loads) {
  const s = host("service.bin", [{ op, text: body, repeat: N, spans: true }], true);
  okay(s.results);
  raw.load[label] = s.results;
  row(`${label}: call`, s.results.map((x) => x.ms));
  phases(s.results);
}
const g = host("service.bin", [{ op: "rowGet", text: JSON.parse(readFileSync(join(source, "fixture.json"), "utf8")).projectId, repeat: 200 }], true);
row("small row get (T7)", okay(g.results).map((x) => x.ms));
writeFileSync(join(out, "bench.json"), JSON.stringify(raw));
