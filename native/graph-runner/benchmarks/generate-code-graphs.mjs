// Generates the C1-C5 Code-node benchmark workflow graphs for native/graph-runner.
//
//   node native/graph-runner/benchmarks/generate-code-graphs.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const graphsDir = join(here, "graphs");
mkdirSync(graphsDir, { recursive: true });

const anyOutput = () => ({ type: "any", type_args: [], optional: false });

function codeNode(id, code, { dynamicProperties = {}, dynamicOutputs = {}, maxResponseMb = 1, timeout = 60 } = {}) {
  return {
    id,
    type: "nodetool.code.Code",
    properties: {
      code,
      timeout,
      max_response_mb: maxResponseMb,
      allow_local_network: false,
      allow_host_filesystem: false
    },
    dynamic_properties: dynamicProperties,
    dynamic_outputs: Object.fromEntries(Object.keys(dynamicOutputs).map((k) => [k, anyOutput()]))
  };
}

function outputNode(id, name) {
  return {
    id,
    type: "nodetool.output.Output",
    properties: { name }
  };
}

function edge(id, source, sourceHandle, target, targetHandle) {
  return { id, source, sourceHandle, target, targetHandle };
}

// ---------------------------------------------------------------------------
// C1 — Session Startup Storm (50 chained tiny Code nodes)
// ---------------------------------------------------------------------------
function buildC1() {
  const stages = 50;
  const nodes = [
    {
      id: "seed",
      type: "nodetool.constant.Integer",
      properties: { value: 0 }
    }
  ];
  const edges = [];

  for (let i = 0; i < stages; i++) {
    const id = `c${i}`;
    nodes.push(
      codeNode(id, "return { x: inputs.x + 1 };", {
        dynamicProperties: { x: 0 },
        dynamicOutputs: { x: true }
      })
    );
    edges.push(
      edge(
        `e${i}`,
        i === 0 ? "seed" : `c${i - 1}`,
        i === 0 ? "output" : "x",
        id,
        "x"
      )
    );
  }

  nodes.push(outputNode("out", "result"));
  edges.push(edge("e_out", `c${stages - 1}`, "x", "out", "value"));
  return { nodes, edges };
}

// ---------------------------------------------------------------------------
// C2 — Pure QuickJS Compute (1 heavy Code node)
// ---------------------------------------------------------------------------
function buildC2() {
  const code = `
const MATH_ITERS = 250000;
const ROW_COUNT = 15000;

let state = 0x12345678 >>> 0;
let hash = 2166136261 >>> 0;
let trig = 0;
for (let i = 0; i < MATH_ITERS; i++) {
  state ^= state << 13;
  state ^= state >>> 17;
  state ^= state << 5;
  state >>>= 0;
  hash = Math.imul(hash ^ (state & 0xff), 16777619) >>> 0;
  if ((i & 7) === 0) {
    trig += Math.sin((state & 0xffff) * 0.0001) * Math.cos((i & 0xfff) * 0.001);
  }
}

const rows = new Array(ROW_COUNT);
for (let i = 0; i < ROW_COUNT; i++) {
  state ^= state << 13;
  state ^= state >>> 17;
  state ^= state << 5;
  state >>>= 0;
  rows[i] = {
    id: i,
    group: state & 31,
    score: (state % 100000) / 100,
    tag: "t" + (state & 15)
  };
}

rows.sort((a, b) => b.score - a.score || a.id - b.id);

const sums = new Float64Array(32);
const counts = new Int32Array(32);
for (let i = 0; i < rows.length; i++) {
  const r = rows[i];
  sums[r.group] += r.score;
  counts[r.group] += 1;
}

let topGroup = 0;
for (let g = 1; g < 32; g++) {
  if (sums[g] > sums[topGroup]) topGroup = g;
}

return {
  summary: {
    count: rows.length,
    groups: 32,
    hash,
    topGroup,
    topScore: rows[0].score,
    trigRounded: Math.round(trig * 1000) / 1000
  }
};
`.trim();

  return {
    nodes: [
      codeNode("compute", code, {
        dynamicOutputs: { summary: true }
      }),
      outputNode("out", "result")
    ],
    edges: [edge("e_out", "compute", "summary", "out", "value")]
  };
}

// ---------------------------------------------------------------------------
// C3 — Binary Buffer Ping-Pong (5 MB Uint8Array across 5 chained Code nodes)
// ---------------------------------------------------------------------------
function buildC3() {
  const stages = 5;
  const nodes = [];
  const edges = [];

  const producerCode = `
const SIZE = 5 * 1024 * 1024;
const buf = new Uint8Array(SIZE);
for (let i = 0; i < SIZE; i += 64) {
  buf[i] = (i * 31) & 0xff;
  buf[i + 1] = ((i >> 6) * 17) & 0xff;
}
await workspace.writeBytes("c3_buf.bin", buf);
let checksum = 0;
for (let i = 0; i < SIZE; i += 4096) checksum = (checksum + buf[i]) >>> 0;
return { meta: { path: "c3_buf.bin", bytes: buf.byteLength, stages: 1, checksum } };
`.trim();

  const relayCode = (stageIndex) => `
const buf = await workspace.readBytes(inputs.meta.path);
const mask = ${(stageIndex * 37) & 0xff};
let checksum = 0;
for (let i = 0; i < buf.byteLength; i += 4096) {
  buf[i] = buf[i] ^ mask;
  checksum = (checksum + buf[i]) >>> 0;
}
await workspace.writeBytes(inputs.meta.path, buf);
return {
  meta: {
    path: inputs.meta.path,
    bytes: buf.byteLength,
    stages: inputs.meta.stages + 1,
    checksum
  }
};
`.trim();

  nodes.push(
    codeNode("s0", producerCode, {
      dynamicOutputs: { meta: true },
      maxResponseMb: 10
    })
  );

  for (let i = 1; i < stages; i++) {
    nodes.push(
      codeNode(`s${i}`, relayCode(i), {
        dynamicProperties: { meta: {} },
        dynamicOutputs: { meta: true },
        maxResponseMb: 10
      })
    );
    edges.push(edge(`e${i}`, `s${i - 1}`, "meta", `s${i}`, "meta"));
  }

  nodes.push(outputNode("out", "result"));
  edges.push(edge("e_out", `s${stages - 1}`, "meta", "out", "value"));
  return { nodes, edges };
}

// ---------------------------------------------------------------------------
// C4 — Structured Object Graph (6 chained Code nodes passing 400 nested rows
//      directly across edges, staying inside the 100 KB per-node output cap)
// ---------------------------------------------------------------------------
function buildC4() {
  const hops = 4; // s0 (build) -> r0..r3 (transform) -> agg (aggregate) = 6 nodes, 5 wire crossings
  const nodes = [];
  const edges = [];

  const buildCode = `
const COUNT = 400;
const regions = ["EMEA", "AMER", "APAC", "LATAM"];
const rows = new Array(COUNT);
for (let i = 0; i < COUNT; i++) {
  rows[i] = {
    id: i,
    ok: (i & 1) === 0,
    score: (i * 17) % 1000,
    tags: ["t" + (i & 7), "g" + (i & 3)],
    m: { a: i & 255, b: (i * 3) & 255 },
    r: regions[i & 3]
  };
}
return { rows };
`.trim();

  const hopCode = (step) => `
const out = new Array(inputs.rows.length);
for (let i = 0; i < inputs.rows.length; i++) {
  const r = inputs.rows[i];
  out[i] = {
    id: r.id,
    ok: r.ok,
    score: r.score + ${step + 1},
    tags: r.tags,
    m: { a: r.m.a + 1, b: r.m.b },
    r: r.r
  };
}
return { rows: out };
`.trim();

  const aggCode = `
let active = 0;
let totalScore = 0;
let aSum = 0;
const byRegion = { EMEA: 0, AMER: 0, APAC: 0, LATAM: 0 };
for (let i = 0; i < inputs.rows.length; i++) {
  const r = inputs.rows[i];
  if (r.ok) active++;
  totalScore += r.score;
  aSum += r.m.a;
  byRegion[r.r] = (byRegion[r.r] || 0) + 1;
}
return {
  summary: {
    count: inputs.rows.length,
    active,
    totalScore,
    aSum,
    byRegion
  }
};
`.trim();

  nodes.push(
    codeNode("build", buildCode, {
      dynamicOutputs: { rows: true }
    })
  );

  let prev = "build";
  for (let i = 0; i < hops; i++) {
    const id = `hop${i}`;
    nodes.push(
      codeNode(id, hopCode(i), {
        dynamicProperties: { rows: [] },
        dynamicOutputs: { rows: true }
      })
    );
    edges.push(edge(`e_${prev}_${id}`, prev, "rows", id, "rows"));
    prev = id;
  }

  nodes.push(
    codeNode("agg", aggCode, {
      dynamicProperties: { rows: [] },
      dynamicOutputs: { summary: true }
    })
  );
  edges.push(edge(`e_${prev}_agg`, prev, "rows", "agg", "rows"));

  nodes.push(outputNode("out", "result"));
  edges.push(edge("e_out", "agg", "summary", "out", "value"));
  return { nodes, edges };
}

// ---------------------------------------------------------------------------
// C5 — Async Host-Bridge Chatter (200 sequential + 200 Promise.all + 50 ws R/W)
// ---------------------------------------------------------------------------
function buildC5() {
  const code = `
const SEQ = 200;
const PAR = 200;
const WS = 50;

const t0 = Date.now();
let lastSeq = "";
for (let i = 0; i < SEQ; i++) {
  lastSeq = await crypto.digest("SHA-256", "seq-item-" + i);
}
const seqMs = Date.now() - t0;

const t1 = Date.now();
const parPromises = new Array(PAR);
for (let i = 0; i < PAR; i++) {
  parPromises[i] = crypto.digest("SHA-256", "par-item-" + i);
}
const parResults = await Promise.all(parPromises);
const parMs = Date.now() - t1;

const t2 = Date.now();
let wsBytes = 0;
for (let i = 0; i < WS; i++) {
  const p = "c5_chatter_" + (i & 7) + ".txt";
  const body = "line-" + i + "-" + lastSeq;
  await workspace.write(p, body);
  const back = await workspace.read(p);
  wsBytes += back.length;
}
const wsMs = Date.now() - t2;

return {
  report: {
    seqCount: SEQ,
    parCount: parResults.length,
    wsOps: WS * 2,
    wsBytes,
    seqMs,
    parMs,
    wsMs,
    lastSeqPrefix: lastSeq.slice(0, 12),
    lastParPrefix: parResults[parResults.length - 1].slice(0, 12)
  }
};
`.trim();

  return {
    nodes: [
      codeNode("chatter", code, {
        dynamicOutputs: { report: true }
      }),
      outputNode("out", "result")
    ],
    edges: [edge("e_out", "chatter", "report", "out", "value")]
  };
}

const specs = [
  ["c1-session-storm.json", buildC1()],
  ["c2-pure-compute.json", buildC2()],
  ["c3-binary-pingpong.json", buildC3()],
  ["c4-structured-rows.json", buildC4()],
  ["c5-bridge-chatter.json", buildC5()]
];

for (const [filename, graph] of specs) {
  const fullPath = join(graphsDir, filename);
  writeFileSync(fullPath, JSON.stringify(graph, null, 2) + "\n", "utf8");
  console.log(`wrote ${fullPath} (${graph.nodes.length} nodes, ${graph.edges.length} edges)`);
}
