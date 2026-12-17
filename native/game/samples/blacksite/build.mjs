import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createBlacksiteDocument } from "../../tests/fixtures/blacksite/adapt.mjs";
import { prepareBlacksiteAssets } from "../../tests/fixtures/blacksite/prepare-assets.mjs";

const output = resolve(process.argv[2] ?? "build/blacksite");
const simulationOnly = process.argv.includes("--simulation");
await mkdir(output, { recursive: true });
const sourceUrl = new URL("../../../../packages/game-runtime/samples/blacksite/game.json", import.meta.url);
const prepared = simulationOnly
  ? { source: JSON.parse(await readFile(sourceUrl, "utf8")), assets: [], facilitySlots: [] }
  : await prepareBlacksiteAssets(output);
const doc = createBlacksiteDocument(prepared.source, prepared.assets, prepared.facilitySlots);
const scene = doc.scenes[0];
delete scene.activeCameraId;
scene.entities = scene.entities.filter(({ id }) =>
  !/^(player$|camera$|muzzle$|drone-|sound-|exit-field|exit-glow)/.test(id));
for (const entity of scene.entities) {
  entity.behaviors = [];
  if (entity.id === "weapon") {
    delete entity.parentId;
    entity.visual.cameraRelative = true;
  }
}
if (simulationOnly) {
  scene.entities = scene.entities.filter(entity => entity.collider);
  delete scene.environment;
}
const boxes = scene.entities.filter(e => e.collider?.shape === "box")
  .map(e => {
    const p = e.transform.position;
    const h = e.collider.halfExtents;
    return [...p.map((x, i) => x - h[i]), ...p.map((x, i) => x + h[i])];
  });
const spawns = [[0, 7], [-8, -16], [8, -9], [0, -22], [-1.6, -2], [9, -24],
  [-9, 7], [9, 5], [0, -31], [-9, -23], [2, -13]].map(([x, z]) => [x, 0.9, z]);
const transform = position => ({ position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
const properties = keys => keys.map(key => ({
  key, valueType: "number", audience: ["ammo", "reload", "hit"].includes(key) ? "owner" : "all"
}));
const names = ["Rook", "Vega", "Flint", "Nyx", "Kite", "Echo"];
for (const [slot, name] of names.entries()) {
  scene.entities.push({
    id: "player_" + (slot + 1), name, playerSpawn: { slot }, transform: transform(spawns[slot]),
    collider: { shape: "capsule", radius: 0.32, halfHeight: 0.55 },
    character: { speed: 7, jumpSpeed: 7.8, maxSlopeDegrees: 45, stepHeight: 0.3,
      motor: { acceleration: 48, braking: 54, airControl: 0.4, maxSlopeDegrees: 45, inheritPlatformVelocity: true } },
    replication: { replicated: true, priority: 10, ownerMode: "player",
      properties: properties(["hp", "ammo", "reload", "yaw", "pitch", "frags", "deaths",
        "points", "total", "lost", "respawn", "shield", "shot", "hit", "rank",
        "endX", "endY", "endZ", "impact"]) },
    behaviors: [{ id: "controls", scriptId: "controls", props: { index: slot + 1 } }]
  });
}
scene.entities.push({
  id: "match", name: "Reactor Cup", transform: transform([0, 0, 0]),
  replication: { replicated: true, priority: 10,
    properties: properties(["phase", "round", "left", "host", "limit", "killer", "victim", "feed"]) },
  behaviors: [{ id: "replication", scriptId: "cup", props: { boxes, spawns },
    maxCommands: 64, maxTickMs: 20, maxStateBytes: 65536 }]
});

const nodes = [];
const panel = (id, x, y, width, height, color = "#05121c", opacity = 0.84) =>
  nodes.push({ kind: "panel", id, offset: { x, y }, width, height, color, opacity });
const label = (id, x, y, width, size, color = "#eefaff", align = "left", text = " ") =>
  nodes.push({ kind: "text", id, offset: { x, y }, width, height: size + 8,
    size, color, align, text, fontId: size >= 30 ? "font-display" : "font-ui" });
const cyan = "#58edff", amber = "#ffb94b";
panel("damage", 0, 0, 1280, 720, "#e93223", 0.22);
panel("strip", 28, 24, 1224, 54);
panel("accent", 28, 24, 5, 54, cyan, 1);
label("brand", 48, 30, 210, 34, cyan, "left", "BLACKSITE");
label("cup", 236, 39, 200, 17, "#eefaff", "left", "REACTOR CUP");
label("clock", 385, 34, 510, 22, amber, "center");
label("leader", 910, 39, 320, 17, cyan, "right");
label("feed", 770, 94, 460, 18, "#ffffff", "right");
panel("vitals", 28, 614, 270, 78);
label("pilot", 46, 620, 250, 16, cyan);
label("health", 46, 643, 240, 32);
panel("mag", 982, 614, 270, 78);
label("roundScore", 994, 620, 240, 16, amber, "right");
label("ammo", 994, 643, 240, 32, "#ffffff", "right");
for (const [i, [x, y, w, h]] of [[626,359,9,2],[645,359,9,2],[639,346,2,9],[639,365,2,9]].entries()) {
  panel("aim" + i, x, y, w, h, "#ffffff", 1);
}
panel("confirm", 637, 357, 6, 6, amber, 1);
panel("board", 350, 124, 580, 408, "#030e18", 0.93);
panel("boardLine", 350, 124, 580, 3, cyan, 1);
label("title", 364, 146, 552, 36, amber, "center");
for (const [i, [x, w, text]] of [[382,205,"PILOT"],[594,94,"FRAGS"],[692,92,"DEATHS"],[806,86,"CUP PT"]].entries()) {
  label("col" + i, x, 210, w, 15, cyan, i ? "right" : "left", text);
  for (let j = 0; j < 6; j++) {
    label("cell" + j + i, x, 248 + j * 42, w, 20, "#ffffff", i ? "right" : "left");
  }
}
panel("banner", 350, 548, 580, 50);
label("status", 355, 558, 570, 22, amber, "center");
label("keys", 300, 656, 680, 16, "#ffffff", "center",
  "WASD   Move     SPACE   Jump     LMB / F   Fire     R   Reload     TAB   Scores");

Object.assign(doc, {
  id: "blacksite-cup", title: "BLACKSITE  /  Reactor Cup", gravity: [0, -23, 0],
  scenes: [scene], prefabs: [], assets: doc.assets.filter(a => !a.id.startsWith("drone")),
  multiplayer: { enabled: true, maxPlayers: 6, tickRate: 60, snapshotRate: 20, reconnectGraceSeconds: 0 },
  camera: { kind: "firstPerson", targetId: "player_1", offset: [0, 0.65, 0],
    yaw: 0, pitch: 0, sensitivity: 0.0025, minPitch: -1.3, maxPitch: 1.3, fov: 78, near: 0.03, far: 160 },
  inputActions: Object.entries({ jump: ["Space"], fire: ["KeyF", "MouseLeft"], reload: ["KeyR"],
    start: ["Enter"], scores: ["Tab"] }).map(([id, bindings]) => ({ id, bindings })),
  scripts: await Promise.all(["controls", "cup"].map(async id => ({
    id, language: "luau", stateVersion: 1, source: await readFile(new URL(id + ".luau", import.meta.url), "utf8")
  }))),
  ui: { safeArea: false, nodes: simulationOnly ? [] : nodes }
});
await writeFile(resolve(output, "game.json"), JSON.stringify(doc, null, 2) + "\n");

