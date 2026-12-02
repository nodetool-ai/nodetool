// Writes the bench fixture: a migrated database with one timeline of about
// 5 MB, its project folder and the save request.
//   node fixture.mjs <out-dir> [bytes]
// Half of the document is clips of the shipped example timelines. The rest is
// caption words, MIDI notes and take histories. Every value passes the real
// schema, and nothing is stripped.
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { timelineDocument } from "@nodetool-ai/protocol/api-schemas/timeline.js";
import { refsOf } from "@nodetool-ai/protocol";
import { Asset, Project, TimelineSequence, closeDb, getRawDb, initMigratedDb } from "@nodetool-ai/models";
import { collectStrippedPaths } from "@nodetool-ai/execution/timeline-debug";

const out = resolve(process.argv[2]);
const target = Number(process.argv[3] ?? 5_000_000);
const here = dirname(fileURLToPath(import.meta.url));
const examples = resolve(here, "../../../../packages/base-nodes/nodetool/examples/timelines");
const hex = () => randomUUID().replaceAll("-", "");
let seed = 7;
const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const size = (v) => Buffer.byteLength(JSON.stringify(v));

const bundles = readdirSync(examples).map((f) => JSON.parse(readFileSync(join(examples, f), "utf8")).document);
const document = { tracks: [], clips: [], markers: [], transcript: [], scriptEnabled: true, tempo: { bpm: 120, offsetMs: 0, timeSignature: { beatsPerBar: 4, beatUnit: 4 } } };

// Example clips, with fresh ids per copy.
for (let copy = 0; size(document) < target * 0.5; copy++) {
  for (const example of bundles) {
    if (size(document) >= target * 0.5) break;
    let text = JSON.stringify({ tracks: example.tracks, clips: example.clips, markers: example.markers });
    for (const item of [...example.tracks, ...example.clips]) text = text.replaceAll(`"${item.id}"`, `"${item.id}_${copy}"`);
    const part = JSON.parse(text);
    document.tracks.push(...part.tracks);
    document.clips.push(...part.clips);
    document.markers.push(...part.markers.map((m) => ({ ...m, id: `${m.id}_${copy}` })));
  }
}
const words = "the quick brown fox jumps over a lazy dog while two editors cut the final scene and grade it".split(" ");
const track = (type, name) => {
  const id = hex();
  document.tracks.push({ id, name, type, index: document.tracks.length, visible: true, locked: false });
  return id;
};
const clip = (trackId, mediaType, startMs, extra) => ({
  id: hex(), trackId, name: `${mediaType} ${document.clips.length}`, startMs, durationMs: 4000, inPointMs: 0, outPointMs: 4000,
  mediaType, sourceType: "generated", status: "generated", locked: false, versions: [], currentAssetId: hex(), ...extra
});
// Captions: 12 words per 4 s clip.
const captions = track("subtitle", "Captions");
for (let i = 0, goal = size(document) + target * 0.2; size(document) < goal; ) {
  const batch = [];
  for (let k = 0; k < 50; k++, i++) {
    const startMs = i * 4000;
    batch.push(clip(captions, "overlay", startMs, {
      caption: { words: Array.from({ length: 12 }, (_, w) => ({ word: words[(i + w) % words.length], startMs: w * 333, endMs: w * 333 + 290, confidence: Math.round(random() * 1000) / 1000 })) },
      speaker: "Speaker 1", paragraphId: hex()
    }));
  }
  document.clips.push(...batch);
}
// MIDI: 200 notes per clip.
const midi = track("midi", "Keys");
for (let i = 0, goal = size(document) + target * 0.15; size(document) < goal; i++) {
  document.clips.push(clip(midi, "midi", i * 4000, {
    notes: Array.from({ length: 200 }, (_, n) => ({ id: hex().slice(0, 12), pitch: 36 + Math.floor(random() * 48), velocity: 1 + Math.floor(random() * 126), startTick: n * 120, durationTick: 110 }))
  }));
}
// Generated shots: six takes each.
const shots = track("video", "Shots");
for (let i = 0; size(document) < target; i++) {
  document.clips.push(clip(shots, "video", i * 4000, {
    prompt: `Wide shot ${i}: ${words.join(" ")}`, provider: "fal_ai", model: "fal-ai/veo3", aspectRatio: "16:9", resolution: "1080p",
    versions: Array.from({ length: 6 }, () => ({
      id: hex(), createdAt: "2026-11-20T10:00:00.000Z", jobId: hex(), assetId: hex(), workflowUpdatedAt: "2026-11-20T09:00:00.000Z",
      dependencyHash: hex(), paramOverridesSnapshot: { prompt: words.join(" "), seed: Math.floor(random() * 1e9), steps: 30 },
      costCredits: 1.25, durationMs: 4000, status: "success", provider: "fal_ai", model: "fal-ai/veo3"
    }))
  }));
}
const parsed = timelineDocument.parse(document);
const stripped = new Set();
collectStrippedPaths(document, parsed, "", stripped);
if (stripped.size) throw new Error(`fixture strips ${[...stripped].slice(0, 5)}`);

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, "project"), { recursive: true });
mkdirSync(join(out, "db"), { recursive: true });
const database = join(out, "db", "nodetool.sqlite3");
await initMigratedDb(database);
const raw = getRawDb();
raw.exec(`create table document_mutations (kind text, document_id text, mutation_id text, result_updated_at text,
  schema_version integer, stripped_json text, created_at text, primary key (kind, document_id, mutation_id))`);
const user = "1";
const project = new Project({ id: hex(), user_id: user, name: "Bench" });
await project.save();
const text = JSON.stringify(parsed);
const row = new TimelineSequence({ user_id: user, project_id: project.id, name: "Bench timeline", fps: 30, width: 1920, height: 1080, duration_ms: 60_000, document: text });
await row.save();
const refs = refsOf("timeline", text);
for (const id of refs) await new Asset({ id, user_id: user, project_id: project.id, name: `${id}.mp4`, content_type: "video/mp4" }).save();

let nodes = 0;
const count = (v) => { nodes++; if (v && typeof v === "object") for (const x of Object.values(v)) count(x); };
count(parsed);
writeFileSync(join(out, "document.json"), text);
writeFileSync(join(out, "fixture.json"), JSON.stringify({
  database, projectDir: join(out, "project"), user, id: row.id, projectId: project.id,
  bytes: Buffer.byteLength(text), clips: parsed.clips.length, tracks: parsed.tracks.length, values: nodes, refs: refs.length,
  tables: raw.prepare("select count(*) n from sqlite_master where type='table'").get().n
}, null, 1));
console.log(readFileSync(join(out, "fixture.json"), "utf8"));
closeDb();
