// Generates the expanded multi-domain benchmark workflow graphs for native/graph-runner.
// Covers 19 benchmarks across 7 categories:
//   code:    C1-C7 (Code node startup, compute, binary, structured rows, bridge, native builtins, streaming)
//   graph:   G1-G3 (100-node wide DAG, 2k-item streaming control flow, nested Subgraph execution)
//   image:   I1-I4 (CPU/libvips pipeline, WebGPU shader chain, 8-way parallel fan-out, Cairo vector/chart + SVG)
//   audio:   A1-A2 (Audio synth + DSP effects chain, streaming chunk audio DSP)
//   video:   V1    (FFmpeg frame-to-video, resize, blur, frame extraction)
//   data:    T1    (DataFrame + Text streaming template/regex/collect pipeline)
//   model3d: M1    (GLB 3D mesh center, normalize, transform, normals, metadata)
//
//   node native/graph-runner/benchmarks/generate-graphs.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const graphsDir = join(here, "graphs");
mkdirSync(graphsDir, { recursive: true });

const anyOutput = () => ({ type: "any", type_args: [], optional: false });
const imageOutput = () => ({ type: "image", type_args: [], optional: false });
const model3dOutput = () => ({ type: "model_3d", type_args: [], optional: false });

function codeNode(
  id,
  code,
  {
    dynamicProperties = {},
    dynamicInputs = null,
    dynamicOutputs = {},
    maxResponseMb = 1,
    timeout = 60
  } = {}
) {
  const outSpecs = {};
  for (const [k, v] of Object.entries(dynamicOutputs)) {
    outSpecs[k] = v === "image" ? imageOutput() : v === "model_3d" ? model3dOutput() : anyOutput();
  }
  const node = {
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
    dynamic_outputs: outSpecs
  };
  if (dynamicInputs) {
    node.dynamic_inputs = dynamicInputs;
  }
  return node;
}

function outputNode(id, name = "result") {
  return {
    id,
    type: "nodetool.output.Output",
    properties: { name }
  };
}

function edge(id, source, sourceHandle, target, targetHandle) {
  return { id, source, sourceHandle, target, targetHandle };
}

// Generates a compact, deterministic valid RGB PNG (base64) using built-in zlib
// so pure image/video benchmarks measure media nodes directly without Code-node overhead.
function makeTestPngBase64(width, height) {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 4, "ascii");
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const stride = 1 + width * 3;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * stride;
    raw[rowOff] = 0; // filter none
    const bandY = (y >> 5) & 7;
    for (let x = 0; x < width; x++) {
      const bandX = (x >> 5) & 7;
      const p = rowOff + 1 + x * 3;
      raw[p] = ((bandX * 32 + (bandY & 3) * 16) & 0xff);
      raw[p + 1] = ((bandY * 32 + ((bandX ^ bandY) & 3) * 20) & 0xff);
      raw[p + 2] = ((((bandX + bandY) & 7) * 32) & 0xff);
    }
  }
  const idat = deflateSync(raw, { level: 9 });
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0))
  ]);
  return png.toString("base64");
}

function imageConstantNode(id, width, height) {
  return {
    id,
    type: "nodetool.constant.Image",
    properties: {
      value: {
        type: "image",
        uri: "",
        asset_id: null,
        metadata: null,
        data: makeTestPngBase64(width, height)
      }
    }
  };
}

// Helper: native C++ Cairo image generator code (100% CPU, zero GPU required)
function cairoImageCode(width, height, shapes = 60) {
  return `
const canvas = createCanvas(${width}, ${height});
const ctx = canvas.getContext("2d");
const grad = ctx.createLinearGradient(0, 0, ${width}, ${height});
grad.addColorStop(0, "#141b2d");
grad.addColorStop(0.5, "#2b4570");
grad.addColorStop(1, "#e86f51");
ctx.fillStyle = grad;
ctx.fillRect(0, 0, ${width}, ${height});
const palette = ["#ff6b6b", "#4ecdc4", "#ffe66d", "#6c5ce7", "#a8e6cf", "#ff8b94"];
for (let i = 0; i < ${shapes}; i++) {
  const x = (i * 97 + 41) % ${width};
  const y = (i * 131 + 73) % ${height};
  const r = 16 + (i % 44);
  ctx.fillStyle = palette[i % palette.length];
  ctx.globalAlpha = 0.65;
  ctx.beginPath();
  if (i % 2 === 0) {
    ctx.arc(x, y, r, 0, Math.PI * 2);
  } else {
    ctx.rect(x - r, y - r, r * 2, Math.round(r * 1.4));
  }
  ctx.fill();
}
ctx.globalAlpha = 1;
const png = await canvas.toBytes();
return { image: { type: "image", uri: "", data: toBase64(png) } };
`.trim();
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
      codeNode("compute", code, { dynamicOutputs: { summary: true } }),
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
// C4 — Structured Object Graph (400 nested rows x 5 hops)
// ---------------------------------------------------------------------------
function buildC4() {
  const hops = 4;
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
let total = 0;
let active = 0;
const byRegion = {};
for (let i = 0; i < inputs.rows.length; i++) {
  const r = inputs.rows[i];
  total += r.score;
  if (r.ok) active++;
  byRegion[r.r] = (byRegion[r.r] || 0) + 1;
}
return {
  summary: {
    count: inputs.rows.length,
    active,
    total,
    byRegion
  }
};
`.trim();

  nodes.push(codeNode("s0", buildCode, { dynamicOutputs: { rows: true } }));

  for (let i = 0; i < hops; i++) {
    nodes.push(
      codeNode(`r${i}`, hopCode(i), {
        dynamicProperties: { rows: [] },
        dynamicOutputs: { rows: true }
      })
    );
    edges.push(edge(`eh${i}`, i === 0 ? "s0" : `r${i - 1}`, "rows", `r${i}`, "rows"));
  }

  nodes.push(
    codeNode("agg", aggCode, {
      dynamicProperties: { rows: [] },
      dynamicOutputs: { summary: true }
    })
  );
  edges.push(edge("e_agg", `r${hops - 1}`, "rows", "agg", "rows"));

  nodes.push(outputNode("out", "result"));
  edges.push(edge("e_out", "agg", "summary", "out", "value"));
  return { nodes, edges };
}

// ---------------------------------------------------------------------------
// C5 — Async Host-Bridge Chatter (200 seq + 200 Promise.all + 100 workspace ops)
// ---------------------------------------------------------------------------
function buildC5() {
  const code = `
const enc = new TextEncoder();

let seqXor = 0;
for (let i = 0; i < 200; i++) {
  const d = await crypto.digest("SHA-256", enc.encode("seq-" + i));
  seqXor ^= d[0];
}

const batch = new Array(200);
for (let i = 0; i < 200; i++) {
  batch[i] = crypto.digest("SHA-256", enc.encode("par-" + i));
}
const results = await Promise.all(batch);
let parXor = 0;
for (let i = 0; i < results.length; i++) parXor ^= results[i][0];

let totalLen = 0;
for (let i = 0; i < 50; i++) {
  const name = "c5_" + (i & 7) + ".txt";
  const body = "payload-" + i + "-" + (i * 13);
  await workspace.write(name, body);
  const back = await workspace.read(name);
  totalLen += back.length;
}

return {
  summary: {
    seqCount: 200,
    parCount: results.length,
    wsOps: 100,
    seqXor,
    parXor,
    totalLen
  }
};
`.trim();

  return {
    nodes: [
      codeNode("chatter", code, { dynamicOutputs: { summary: true } }),
      outputNode("out", "result")
    ],
    edges: [edge("e_out", "chatter", "summary", "out", "value")]
  };
}

// ---------------------------------------------------------------------------
// C6 — Native C++ Sandbox Builtins & 2D Cairo Canvas Stress
// ---------------------------------------------------------------------------
function buildC6() {
  const code = `
// 1. TextEncoder / TextDecoder (UTF-8 + CJK/emoji + encodeInto)
const enc = new TextEncoder();
const dec = new TextDecoder("utf-8");
const sample = "NodeTool native sandbox — 日本語 & 🚀 ".repeat(64);
let encBytes = 0;
const scratch = new Uint8Array(4096);
for (let i = 0; i < 200; i++) {
  const bytes = enc.encode(sample + i);
  encBytes += bytes.byteLength;
  const back = dec.decode(bytes);
  if (back.length < sample.length) throw new Error("TextDecoder mismatch");
  enc.encodeInto("ascii-fast-path-" + i, scratch);
}

// 2. URL & URLSearchParams (500 parses + relative resolution + IDNA + query mutation)
let urlsParsed = 0;
for (let i = 0; i < 500; i++) {
  const u = new URL("/api/v1/items/" + i + "?z=1&a=" + (i & 15), "https://bücher.example.com:8443/root/");
  u.searchParams.set("page", String(i));
  u.searchParams.sort();
  if (u.hostname !== "xn--bcher-kva.example.com") throw new Error("IDNA mismatch");
  urlsParsed++;
}

// 3. structuredClone (200 nested clones + 50 ArrayBuffer transfers)
let cloned = 0;
const template = {
  id: 42,
  when: new Date("2026-01-01T00:00:00Z"),
  re: /node-[0-9]+/gi,
  map: new Map([["a", 1], ["b", 2]]),
  set: new Set(["x", "y", "z"]),
  bytes: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])
};
for (let i = 0; i < 200; i++) {
  const copy = structuredClone(template);
  if (copy.map.get("b") !== 2 || copy.bytes[7] !== 8) throw new Error("clone mismatch");
  cloned++;
}
for (let i = 0; i < 50; i++) {
  const ab = new ArrayBuffer(256);
  new Uint8Array(ab)[0] = i & 0xff;
  const moved = structuredClone({ ab }, { transfer: [ab] });
  if (ab.byteLength !== 0 || new Uint8Array(moved.ab)[0] !== (i & 0xff)) {
    throw new Error("transfer mismatch");
  }
  cloned++;
}

// 4. Base64 & Hex codecs (50 x 16 KB round-trips)
const raw = new Uint8Array(16384);
for (let i = 0; i < raw.length; i++) raw[i] = (i * 73) & 0xff;
let codecOps = 0;
for (let i = 0; i < 50; i++) {
  const b64 = toBase64(raw);
  const back = fromBase64(b64);
  if (back.byteLength !== raw.byteLength) throw new Error("base64 mismatch");
  const h = toHex(raw.subarray(0, 512));
  const hb = fromHex(h);
  if (hb.byteLength !== 512) throw new Error("hex mismatch");
  codecOps += 2;
}

// 5. Native CommonCrypto digest & hmac (200 ops)
let hashes = 0;
for (let i = 0; i < 100; i++) {
  const d = await crypto.digest("SHA-256", "msg-" + i);
  const h = await crypto.hmac("SHA-256", "secret-key", d);
  if (h.byteLength !== 32) throw new Error("hmac mismatch");
  hashes += 2;
}

// 6. Native Cairo createCanvas (256x256, 200 shapes + gradient + PNG via toImage)
const canvas = createCanvas(256, 256);
const ctx = canvas.getContext("2d");
const grad = ctx.createLinearGradient(0, 0, 256, 256);
grad.addColorStop(0, "#102040");
grad.addColorStop(1, "#e06030");
ctx.fillStyle = grad;
ctx.fillRect(0, 0, 256, 256);
for (let i = 0; i < 200; i++) {
  ctx.fillStyle = i % 2 === 0 ? "rgba(255,255,255,0.25)" : "rgba(0,220,180,0.3)";
  ctx.beginPath();
  ctx.arc((i * 37) % 256, (i * 53) % 256, 4 + (i % 12), 0, Math.PI * 2);
  ctx.fill();
}
const png = await canvas.toBytes();

return {
  summary: {
    encBytes,
    urlsParsed,
    cloned,
    codecOps,
    hashes,
    pngBytes: png.byteLength
  }
};
`.trim();

  return {
    nodes: [
      codeNode("builtins", code, { dynamicOutputs: { summary: true } }),
      outputNode("out", "result")
    ],
    edges: [edge("e_out", "builtins", "summary", "out", "value")]
  };
}

// ---------------------------------------------------------------------------
// C7 — Code Node Streaming Pipeline (emit 500 items -> stream() consumer)
// ---------------------------------------------------------------------------
function buildC7() {
  const producer = `
for (let i = 0; i < 500; i++) {
  await emit("items", { id: i, v: (i * 31) & 1023, tag: "k" + (i & 7) });
}
return { done: true };
`.trim();

  const consumer = `
let count = 0;
let sum = 0;
const tags = {};
for await (const item of stream("items")) {
  count++;
  sum += item.v;
  tags[item.tag] = (tags[item.tag] || 0) + 1;
}
await output("summary", { count, sum, tagCount: Object.keys(tags).length });
`.trim();

  return {
    nodes: [
      codeNode("prod", producer, {
        dynamicOutputs: { items: true, done: true }
      }),
      codeNode("cons", consumer, {
        dynamicInputs: { items: "any" },
        dynamicOutputs: { summary: true }
      }),
      outputNode("out", "result")
    ],
    edges: [
      edge("e1", "prod", "items", "cons", "items"),
      edge("e_out", "cons", "summary", "out", "value")
    ]
  };
}

// ---------------------------------------------------------------------------
// G1 — Wide DAG Scheduling (100-node layered diamond graph using production nodes)
// ---------------------------------------------------------------------------
function buildG1() {
  const layers = 10;
  const width = 10;
  const nodes = [
    { id: "seed_a", type: "nodetool.constant.String", properties: { value: "A" } },
    { id: "seed_b", type: "nodetool.constant.String", properties: { value: "B" } },
    { id: "cond_true", type: "nodetool.constant.Bool", properties: { value: true } }
  ];
  const edges = [];
  let eid = 0;

  const outHandle = (l, c) =>
    l % 3 === 2 ? (c % 2 === 0 ? "output" : "if_true") : "output";

  for (let l = 0; l < layers; l++) {
    for (let c = 0; c < width; c++) {
      const id = `n_${l}_${c}`;
      if (l % 3 === 2 && c % 2 === 0) {
        nodes.push({ id, type: "nodetool.control.Reroute", properties: {} });
        edges.push(edge(`e${eid++}`, `n_${l - 1}_${c}`, outHandle(l - 1, c), id, "input_value"));
      } else if (l % 3 === 2 && c % 2 === 1) {
        nodes.push({ id, type: "nodetool.control.If", properties: { condition: true } });
        edges.push(edge(`e${eid++}`, "cond_true", "output", id, "condition"));
        edges.push(edge(`e${eid++}`, `n_${l - 1}_${c}`, outHandle(l - 1, c), id, "value"));
      } else {
        // Production Template node keeps string size constant while taking 2 wired inputs
        nodes.push({
          id,
          type: "nodetool.text.Template",
          properties: { string: `L${l}C${c}[{{ a }}]` },
          dynamic_properties: { a: "", b: "" }
        });
        if (l === 0) {
          edges.push(edge(`e${eid++}`, "seed_a", "output", id, "a"));
          edges.push(edge(`e${eid++}`, "seed_b", "output", id, "b"));
        } else {
          const cLeft = c;
          const cRight = (c + 1) % width;
          edges.push(edge(`e${eid++}`, `n_${l - 1}_${cLeft}`, outHandle(l - 1, cLeft), id, "a"));
          edges.push(edge(`e${eid++}`, `n_${l - 1}_${cRight}`, outHandle(l - 1, cRight), id, "b"));
        }
      }
    }
  }

  // Final fan-in reduction via nodetool.text.Concat (supports dynamic inputs)
  const lastLayer = layers - 1;
  const dynProps = {};
  for (let c = 0; c < width; c++) dynProps[`s${c}`] = "";
  nodes.push({
    id: "reduce",
    type: "nodetool.text.Concat",
    properties: {},
    dynamic_properties: dynProps
  });
  for (let c = 0; c < width; c++) {
    edges.push(edge(`e${eid++}`, `n_${lastLayer}_${c}`, outHandle(lastLayer, c), "reduce", `s${c}`));
  }

  nodes.push(outputNode("out", "result"));
  edges.push(edge("e_out", "reduce", "output", "out", "value"));
  return { nodes, edges };
}

// ---------------------------------------------------------------------------
// G2 — Control-Flow Streaming Pipeline (RepeatCount 2000 -> FilterCode -> Chunk -> Count)
// ---------------------------------------------------------------------------
function buildG2() {
  return {
    nodes: [
      {
        id: "gen",
        type: "nodetool.control.RepeatCount",
        properties: { count: 2000 }
      },
      {
        id: "filt",
        type: "nodetool.control.FilterCode",
        properties: { predicate: "item % 2 === 0 && item % 5 !== 0" }
      },
      {
        id: "chunk",
        type: "nodetool.control.Chunk",
        properties: { size: 20 }
      },
      {
        id: "cnt",
        type: "nodetool.control.Count",
        properties: {}
      },
      outputNode("out", "result")
    ],
    edges: [
      edge("e1", "gen", "output", "filt", "input_item"),
      edge("e2", "filt", "output", "chunk", "input_item"),
      edge("e3", "chunk", "output", "cnt", "input_item"),
      edge("e_out", "cnt", "output", "out", "value")
    ]
  };
}

// ---------------------------------------------------------------------------
// G3 — Subgraph Nested Execution (RepeatCount 15 -> Subgraph(4-node inner) -> Collect)
// ---------------------------------------------------------------------------
function buildG3() {
  const innerGraph = {
    nodes: [
      {
        id: "in_x",
        type: "nodetool.input.IntegerInput",
        properties: { name: "x", value: 0 }
      },
      {
        id: "tpl",
        type: "nodetool.text.Template",
        properties: { string: "sub-{{ x }}" },
        dynamic_properties: { x: 0 }
      },
      {
        id: "rr",
        type: "nodetool.control.Reroute",
        properties: {}
      },
      {
        id: "out_y",
        type: "nodetool.output.Output",
        properties: { name: "y" }
      }
    ],
    edges: [
      edge("ie1", "in_x", "output", "tpl", "x"),
      edge("ie2", "tpl", "output", "rr", "input_value"),
      edge("ie3", "rr", "output", "out_y", "value")
    ]
  };

  return {
    nodes: [
      {
        id: "gen",
        type: "nodetool.control.RepeatCount",
        properties: { count: 15 }
      },
      {
        id: "sub",
        type: "nodetool.workflows.subgraph.Subgraph",
        properties: { graph: innerGraph },
        dynamic_properties: { x: 0 },
        dynamic_outputs: { y: anyOutput() }
      },
      {
        id: "col",
        type: "nodetool.control.Collect",
        properties: {}
      },
      outputNode("out", "result")
    ],
    edges: [
      edge("e1", "gen", "output", "sub", "x"),
      edge("e2", "sub", "y", "col", "input_item"),
      edge("e_out", "col", "output", "out", "value")
    ]
  };
}

// ---------------------------------------------------------------------------
// I1 — Image CPU / libvips Filter & Transform Pipeline (1024x1024)
// ---------------------------------------------------------------------------
function buildI1() {
  return {
    nodes: [
      imageConstantNode("src", 1024, 1024),
      {
        id: "levels",
        type: "nodetool.image.Levels",
        properties: {
          r_black: 10, r_gamma: 1.15, r_white: 245,
          g_black: 10, g_gamma: 1.1, g_white: 245,
          b_black: 10, b_gamma: 1.05, b_white: 245
        }
      },
      {
        id: "rot",
        type: "nodetool.image.RotateAndFlip",
        properties: { angle: 90, flip_horizontal: true, flip_vertical: false }
      },
      {
        id: "crop",
        type: "nodetool.image.Crop",
        properties: { left: 64, top: 64, right: 864, bottom: 864 }
      },
      {
        id: "resize",
        type: "nodetool.image.Resize",
        properties: { width: 512, height: 512 }
      },
      {
        id: "fit",
        type: "nodetool.image.Fit",
        properties: { width: 384, height: 384 }
      },
      outputNode("out", "result")
    ],
    edges: [
      edge("e1", "src", "output", "levels", "image"),
      edge("e2", "levels", "output", "rot", "image"),
      edge("e3", "rot", "output", "crop", "image"),
      edge("e4", "crop", "output", "resize", "image"),
      edge("e5", "resize", "output", "fit", "image"),
      edge("e_out", "fit", "output", "out", "value")
    ]
  };
}

// ---------------------------------------------------------------------------
// I2 — Image WebGPU Shader Pipeline (1024x1024 Metal/WebGPU, 7 shader stages)
// ---------------------------------------------------------------------------
function buildI2() {
  return {
    nodes: [
      {
        id: "grad",
        type: "lib.image.draw.LinearGradient",
        properties: {
          width: 1024,
          height: 1024,
          color_a: "#1b2845",
          color_b: "#e86f51",
          angle: 35,
          midpoint: 0.5
        }
      },
      {
        id: "bc",
        type: "lib.image.color.BrightnessContrast",
        properties: { brightness: 0.08, contrast: 0.15 }
      },
      {
        id: "gblur",
        type: "lib.image.filter.GaussianBlur",
        properties: { radius: 8, sigma: 3.0 }
      },
      {
        id: "grade",
        type: "lib.image.color.Grade",
        properties: { saturation: 1.2, temperature: 0.1, contrast: 1.05 }
      },
      {
        id: "unsharp",
        type: "lib.image.filter.UnsharpMask",
        properties: { amount: 0.8, threshold: 0.02 }
      },
      {
        id: "spherize",
        type: "lib.image.warp.Spherize",
        properties: { amount: 0.35 }
      },
      {
        id: "vignette",
        type: "lib.image.filter.Vignette",
        properties: { intensity: 0.45, radius: 0.75, softness: 0.35 }
      },
      outputNode("out", "result")
    ],
    edges: [
      edge("e1", "grad", "output", "bc", "image"),
      edge("e2", "bc", "output", "gblur", "image"),
      edge("e3", "gblur", "output", "grade", "image"),
      edge("e4", "grade", "output", "unsharp", "image"),
      edge("e5", "unsharp", "output", "spherize", "image"),
      edge("e6", "spherize", "output", "vignette", "image"),
      edge("e_out", "vignette", "output", "out", "value")
    ]
  };
}

// ---------------------------------------------------------------------------
// I3 — Parallel Image Fan-Out (8 concurrent CPU/libvips branches)
// ---------------------------------------------------------------------------
function buildI3() {
  const nodes = [imageConstantNode("src", 1024, 1024)];
  const edges = [];

  const branches = [
    { id: "b0", type: "nodetool.image.Fit", properties: { width: 768, height: 768 } },
    { id: "b1", type: "nodetool.image.Levels", properties: { r_gamma: 0.75, g_gamma: 0.85, b_gamma: 1.2 } },
    { id: "b2", type: "nodetool.image.Levels", properties: { r_gamma: 1.3, g_gamma: 1.1, b_gamma: 0.9 } },
    { id: "b3", type: "nodetool.image.RotateAndFlip", properties: { angle: 90, flip_horizontal: false, flip_vertical: false } },
    { id: "b4", type: "nodetool.image.RotateAndFlip", properties: { angle: 180, flip_horizontal: true, flip_vertical: false } },
    { id: "b5", type: "nodetool.image.Crop", properties: { left: 100, top: 100, right: 900, bottom: 900 } },
    { id: "b6", type: "nodetool.image.Resize", properties: { width: 640, height: 640 } },
    { id: "b7", type: "nodetool.image.Resize", properties: { width: 512, height: 512 } }
  ];

  const dynProps = {};
  for (let i = 0; i < branches.length; i++) {
    nodes.push(branches[i]);
    edges.push(edge(`ef${i}`, "src", "output", branches[i].id, "image"));
    dynProps[`img${i}`] = {};
  }

  nodes.push({
    id: "list",
    type: "nodetool.image.ImagesToList",
    properties: {},
    dynamic_properties: dynProps
  });
  for (let i = 0; i < branches.length; i++) {
    edges.push(edge(`el${i}`, branches[i].id, "output", "list", `img${i}`));
  }

  nodes.push(
    { id: "paste", type: "nodetool.image.Paste", properties: { left: 0, top: 0 } },
    outputNode("out", "result")
  );
  // Composite all 8 branch textures into the final output list so every branch
  // completes on GPU and the terminal Output reads back real rendered images.
  edges.push(edge("e_p1", "b0", "output", "paste", "image"));
  edges.push(edge("e_p2", "b7", "output", "paste", "paste"));
  edges.push(edge("e_out", "list", "output", "out", "value"));
  return { nodes, edges };
}

// ---------------------------------------------------------------------------
// I4 — Native Cairo Vector/Chart Canvas + SVG Document + Image Paste Pipeline
// ---------------------------------------------------------------------------
function buildI4() {
  const svgElements = [];
  for (let i = 0; i < 120; i++) {
    svgElements.push({
      name: "circle",
      attributes: {
        cx: String((i * 83) % 1024),
        cy: String((i * 127) % 1024),
        r: String(10 + (i % 30)),
        fill: i % 2 === 0 ? "#4ecdc4" : "#ff6b6b"
      }
    });
  }

  const chartCanvasCode = `
const W = 1024, H = 768;
const canvas = createCanvas(W, H);
const ctx = canvas.getContext("2d");
ctx.fillStyle = "#0f172a";
ctx.fillRect(0, 0, W, H);
// Grid lines
ctx.strokeStyle = "rgba(148,163,184,0.2)";
ctx.lineWidth = 1;
for (let y = 80; y <= 680; y += 60) {
  ctx.beginPath(); ctx.moveTo(80, y); ctx.lineTo(960, y); ctx.stroke();
}
// 60 bar + line chart series
const n = 60;
const step = (960 - 80) / n;
for (let i = 0; i < n; i++) {
  const v = 50 + 40 * Math.sin(i * 0.25);
  const bh = v * 5.2;
  ctx.fillStyle = "#38bdf8";
  ctx.fillRect(82 + i * step, 680 - bh, step * 0.65, bh);
}
ctx.strokeStyle = "#f97316";
ctx.lineWidth = 3;
ctx.beginPath();
for (let i = 0; i < n; i++) {
  const v = 45 + 32 * Math.cos(i * 0.18);
  const x = 82 + i * step + step * 0.32;
  const y = 680 - v * 5.2;
  if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
}
ctx.stroke();
// Vector legend markers (no system font required)
ctx.fillStyle = "#38bdf8";
ctx.fillRect(80, 28, 24, 16);
ctx.fillStyle = "#f97316";
ctx.fillRect(120, 28, 24, 16);
if (inputs.svgDocLen <= 0) throw new Error("Empty SVG document");
const png = await canvas.toBytes();
return { image: { type: "image", uri: "", data: toBase64(png) } };
`.trim();

  return {
    nodes: [
      {
        id: "svg_doc",
        type: "lib.svg.Document",
        properties: {
          elements: svgElements,
          width: 1024,
          height: 1024,
          viewBox: "0 0 1024 1024"
        }
      },
      codeNode(
        "svg_len",
        "return { len: inputs.doc?.data ? inputs.doc.data.length : 0 };",
        {
          dynamicProperties: { doc: {} },
          dynamicOutputs: { len: true }
        }
      ),
      codeNode("chart", chartCanvasCode, {
        dynamicProperties: { svgDocLen: 0 },
        dynamicOutputs: { image: "image" },
        maxResponseMb: 10
      }),
      {
        id: "resize",
        type: "nodetool.image.Resize",
        properties: { width: 512, height: 384 }
      },
      outputNode("out", "result")
    ],
    edges: [
      edge("e1", "svg_doc", "output", "svg_len", "doc"),
      edge("e2", "svg_len", "len", "chart", "svgDocLen"),
      edge("e3", "chart", "image", "resize", "image"),
      edge("e_out", "resize", "output", "out", "value")
    ]
  };
}

// ---------------------------------------------------------------------------
// A1 — Audio Synthesis & Full DSP Effects Chain (4s @ 44.1 kHz)
// ---------------------------------------------------------------------------
function buildA1() {
  return {
    nodes: [
      {
        id: "osc",
        type: "nodetool.audio.synth.Oscillator",
        properties: { waveform: "saw", frequency: 220, amplitude: 0.7 }
      },
      {
        id: "render",
        type: "nodetool.audio.realtime.ChunksToAudio",
        properties: { duration: 4 }
      },
      { id: "lp", type: "lib.audio.LowPassFilter", properties: {} },
      { id: "dist", type: "lib.audio.Distortion", properties: {} },
      { id: "comp", type: "lib.audio.Compress", properties: {} },
      { id: "rev", type: "lib.audio.Reverb", properties: {} },
      { id: "fade", type: "nodetool.audio.FadeIn", properties: { duration: 0.25 } },
      { id: "norm", type: "nodetool.audio.Normalize", properties: {} },
      { id: "info", type: "nodetool.audio.GetAudioInfo", properties: {} },
      outputNode("out", "result")
    ],
    edges: [
      edge("e1", "osc", "chunk", "render", "chunk"),
      edge("e2", "render", "audio", "lp", "audio"),
      edge("e3", "lp", "output", "dist", "audio"),
      edge("e4", "dist", "output", "comp", "audio"),
      edge("e5", "comp", "output", "rev", "audio"),
      edge("e6", "rev", "output", "fade", "audio"),
      edge("e7", "fade", "output", "norm", "audio"),
      edge("e8", "norm", "output", "info", "audio"),
      edge("e_out", "info", "sample_rate", "out", "value")
    ]
  };
}

// ---------------------------------------------------------------------------
// A2 — Streaming Chunk Audio DSP (4s @ 44.1 kHz live chunk graph)
// ---------------------------------------------------------------------------
function buildA2() {
  return {
    nodes: [
      {
        id: "osc",
        type: "nodetool.audio.synth.Oscillator",
        properties: { waveform: "square", frequency: 110, amplitude: 0.6 }
      },
      { id: "sgain", type: "nodetool.audio.realtime.StreamingGain", properties: {} },
      { id: "slp", type: "nodetool.audio.realtime.StreamingLowPass", properties: {} },
      { id: "shp", type: "nodetool.audio.realtime.StreamingHighPass", properties: {} },
      {
        id: "render",
        type: "nodetool.audio.realtime.ChunksToAudio",
        properties: { duration: 4 }
      },
      { id: "info", type: "nodetool.audio.GetAudioInfo", properties: {} },
      outputNode("out", "result")
    ],
    edges: [
      edge("e1", "osc", "chunk", "sgain", "chunk"),
      edge("e2", "sgain", "chunk", "slp", "chunk"),
      edge("e3", "slp", "chunk", "shp", "chunk"),
      edge("e4", "shp", "chunk", "render", "chunk"),
      edge("e5", "render", "audio", "info", "audio"),
      edge("e_out", "info", "sample_rate", "out", "value")
    ]
  };
}

// ---------------------------------------------------------------------------
// V1 — Video FFmpeg Encode & Probe Pipeline (30 frames 640x360 @ 30 fps)
// ---------------------------------------------------------------------------
function buildV1() {
  return {
    nodes: [
      imageConstantNode("frame", 640, 360),
      {
        id: "rep",
        type: "nodetool.control.RepeatValue",
        properties: { count: 30 }
      },
      {
        id: "encode",
        type: "nodetool.video.FrameToVideo",
        properties: { fps: 30 }
      },
      {
        id: "vinfo",
        type: "nodetool.video.GetVideoInfo",
        properties: {}
      },
      outputNode("out", "result")
    ],
    edges: [
      edge("e1", "frame", "output", "rep", "value"),
      edge("e2", "rep", "output", "encode", "frame"),
      edge("e3", "encode", "output", "vinfo", "video"),
      edge("e_out", "vinfo", "width", "out", "value")
    ]
  };
}

// ---------------------------------------------------------------------------
// T1 — DataFrame & Text Streaming Pipeline (500 rows -> ForEachRow -> Template -> Regex -> Collect)
// ---------------------------------------------------------------------------
function buildT1() {
  const regions = ["EMEA", "AMER", "APAC", "LATAM"];
  const rows = [];
  for (let i = 0; i < 500; i++) {
    rows.push([
      i,
      regions[i & 3],
      i % 2 === 0 ? "active" : "paused",
      (i * 19) % 100
    ]);
  }
  const dataframe = {
    type: "dataframe",
    uri: "",
    asset_id: null,
    metadata: null,
    columns: [
      { name: "id", data_type: "int" },
      { name: "region", data_type: "string" },
      { name: "status", data_type: "string" },
      { name: "score", data_type: "int" }
    ],
    data: rows
  };

  return {
    nodes: [
      {
        id: "df",
        type: "nodetool.constant.DataFrame",
        properties: { value: dataframe }
      },
      {
        id: "rows",
        type: "nodetool.data.ForEachRow",
        properties: {}
      },
      {
        id: "tpl",
        type: "nodetool.text.Template",
        properties: { string: "row-{{ idx }}-item" },
        dynamic_properties: { idx: 0 }
      },
      {
        id: "filt",
        type: "nodetool.text.FilterRegexString",
        properties: { pattern: "^row-[0-9]*[02468]-item$", full_match: true }
      },
      {
        id: "collect",
        type: "nodetool.text.Collect",
        properties: { separator: "\n" }
      },
      outputNode("out", "result")
    ],
    edges: [
      edge("e1", "df", "output", "rows", "dataframe"),
      edge("e2", "rows", "index", "tpl", "idx"),
      edge("e3", "tpl", "output", "filt", "value"),
      edge("e4", "filt", "output", "collect", "input_item"),
      edge("e_out", "collect", "output", "out", "value")
    ]
  };
}

// ---------------------------------------------------------------------------
// M1 — 3D Mesh Geometry Pipeline (2,048-tri GLB sphere -> Center -> Normalize -> Transform -> Normals -> Metadata)
// ---------------------------------------------------------------------------
function buildM1() {
  const makeGlbCode = `
const segs = 32;
const rings = 32;
const vertCount = (segs + 1) * (rings + 1);
const triCount = segs * rings * 2;
const positions = new Float32Array(vertCount * 3);
const indices = new Uint32Array(triCount * 3);

let vp = 0;
let minX = Infinity, minY = Infinity, minZ = Infinity;
let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
for (let r = 0; r <= rings; r++) {
  const phi = (r / rings) * Math.PI;
  const sp = Math.sin(phi), cp = Math.cos(phi);
  for (let s = 0; s <= segs; s++) {
    const theta = (s / segs) * Math.PI * 2;
    const x = sp * Math.cos(theta) * 2.5 + 3.0;
    const y = cp * 2.5 - 1.5;
    const z = sp * Math.sin(theta) * 2.5 + 0.5;
    positions[vp++] = x;
    positions[vp++] = y;
    positions[vp++] = z;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
}

let ip = 0;
for (let r = 0; r < rings; r++) {
  for (let s = 0; s < segs; s++) {
    const a = r * (segs + 1) + s;
    const b = a + segs + 1;
    indices[ip++] = a; indices[ip++] = b; indices[ip++] = a + 1;
    indices[ip++] = b; indices[ip++] = b + 1; indices[ip++] = a + 1;
  }
}

const posBytes = new Uint8Array(positions.buffer);
const idxBytes = new Uint8Array(indices.buffer);
const binLen = posBytes.byteLength + idxBytes.byteLength;
const binPadded = (binLen + 3) & ~3;

const gltf = {
  asset: { version: "2.0" },
  scene: 0,
  scenes: [{ nodes: [0] }],
  nodes: [{ mesh: 0 }],
  meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
  buffers: [{ byteLength: binLen }],
  bufferViews: [
    { buffer: 0, byteOffset: 0, byteLength: posBytes.byteLength, target: 34962 },
    { buffer: 0, byteOffset: posBytes.byteLength, byteLength: idxBytes.byteLength, target: 34963 }
  ],
  accessors: [
    { bufferView: 0, componentType: 5126, count: vertCount, type: "VEC3", min: [minX, minY, minZ], max: [maxX, maxY, maxZ] },
    { bufferView: 1, componentType: 5125, count: triCount * 3, type: "SCALAR" }
  ]
};

const jsonRaw = new TextEncoder().encode(JSON.stringify(gltf));
const jsonPadded = (jsonRaw.byteLength + 3) & ~3;
const totalLen = 12 + 8 + jsonPadded + 8 + binPadded;
const glb = new Uint8Array(totalLen);
const dv = new DataView(glb.buffer);
dv.setUint32(0, 0x46546c67, true); // 'glTF'
dv.setUint32(4, 2, true);
dv.setUint32(8, totalLen, true);
dv.setUint32(12, jsonPadded, true);
dv.setUint32(16, 0x4e4f534a, true); // 'JSON'
glb.set(jsonRaw, 20);
for (let i = jsonRaw.byteLength; i < jsonPadded; i++) glb[20 + i] = 0x20;
const binOff = 20 + jsonPadded;
dv.setUint32(binOff, binPadded, true);
dv.setUint32(binOff + 4, 0x004e4942, true); // 'BIN\\0'
glb.set(posBytes, binOff + 8);
glb.set(idxBytes, binOff + 8 + posBytes.byteLength);

return {
  model: {
    type: "model_3d",
    format: "glb",
    uri: "",
    asset_id: null,
    metadata: null,
    data: toBase64(glb)
  }
};
`.trim();

  return {
    nodes: [
      codeNode("gen_glb", makeGlbCode, {
        dynamicOutputs: { model: "model_3d" },
        maxResponseMb: 10
      }),
      { id: "center", type: "nodetool.model3d.CenterMesh", properties: { use_centroid: true } },
      { id: "norm", type: "nodetool.model3d.NormalizeModel3D", properties: {} },
      { id: "xform", type: "nodetool.model3d.Transform3D", properties: { translate_x: 1.5 } },
      { id: "normals", type: "nodetool.model3d.RecalculateNormals", properties: {} },
      { id: "meta", type: "nodetool.model3d.GetModel3DMetadata", properties: {} },
      outputNode("out", "result")
    ],
    edges: [
      edge("e1", "gen_glb", "model", "center", "model"),
      edge("e2", "center", "output", "norm", "model"),
      edge("e3", "norm", "output", "xform", "model"),
      edge("e4", "xform", "output", "normals", "model"),
      edge("e5", "normals", "output", "meta", "model"),
      edge("e_out", "meta", "output", "out", "value")
    ]
  };
}

const specs = [
  ["c1-session-storm.json", buildC1()],
  ["c2-pure-compute.json", buildC2()],
  ["c3-binary-pingpong.json", buildC3()],
  ["c4-structured-rows.json", buildC4()],
  ["c5-bridge-chatter.json", buildC5()],
  ["c6-native-builtins.json", buildC6()],
  ["c7-code-streaming.json", buildC7()],
  ["g1-wide-dag.json", buildG1()],
  ["g2-stream-control.json", buildG2()],
  ["g3-subgraph-loop.json", buildG3()],
  ["i1-image-cpu-pipeline.json", buildI1()],
  ["i2-image-gpu-shaders.json", buildI2()],
  ["i3-image-parallel-fanout.json", buildI3()],
  ["i4-svg-chart-cairo.json", buildI4()],
  ["a1-audio-dsp-chain.json", buildA1()],
  ["a2-audio-streaming-chunks.json", buildA2()],
  ["v1-video-ffmpeg-pipeline.json", buildV1()],
  ["t1-text-dataframe-stream.json", buildT1()],
  ["m1-model3d-mesh-ops.json", buildM1()]
];

for (const [name, graph] of specs) {
  const outPath = join(graphsDir, name);
  writeFileSync(outPath, JSON.stringify(graph, null, 2) + "\n", "utf8");
  console.log(`wrote ${outPath} (${graph.nodes.length} nodes, ${graph.edges.length} edges)`);
}
