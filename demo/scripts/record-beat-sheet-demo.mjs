/**
 * Records real NodeTool UI workflows for the Beat Sheet explainer video
 * against a disposable NodeTool app (`serveApp.ts --state seeded-demo`).
 *
 * Usage (while serveApp.ts is running on :3016 / :7796):
 *   BEAT_SHEET_WEB_URL=http://127.0.0.1:3016 node demo/scripts/record-beat-sheet-demo.mjs
 *
 * Outputs:
 *   demo/public/casts/beat-sheet-demo/clip-01-setup.mp4
 *   demo/public/casts/beat-sheet-demo/clip-02-beatsheet.mp4
 *   demo/public/casts/beat-sheet-demo/clip-03-livesync.mp4
 *   demo/public/casts/beat-sheet-demo/clip-04-cut.mp4
 *   demo/src/beatsheetdemo/recordedMetrics.json
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEMO_DIR = path.resolve(CURRENT_DIR, "..");
const REPO_ROOT = path.resolve(DEMO_DIR, "..");
const CAST_DIR = path.join(DEMO_DIR, "public/casts/beat-sheet-demo");
const RAW_DIR = path.join(DEMO_DIR, ".tmp/beat-sheet-demo-raw");
const LAUNDRY_DIR = path.join(DEMO_DIR, "public/casts/heroflow/laundry");
const METRICS_PATH = path.join(
  DEMO_DIR,
  "src/beatsheetdemo/recordedMetrics.json"
);

const WEB_URL = process.env.BEAT_SHEET_WEB_URL ?? "http://127.0.0.1:3016";
const VIEWPORT = { width: 1440, height: 900 };
const ONLY = process.env.ONLY
  ? new Set(process.env.ONLY.split(",").map((s) => s.trim()))
  : null;

fs.mkdirSync(CAST_DIR, { recursive: true });
fs.mkdirSync(RAW_DIR, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function ffmpeg(args) {
  execFileSync("npx", ["remotion", "ffmpeg", "-v", "error", "-y", ...args], {
    cwd: DEMO_DIR,
    stdio: "pipe"
  });
}

function ffprobeDuration(filePath) {
  const out = execFileSync(
    "npx",
    [
      "remotion",
      "ffprobe",
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      filePath
    ],
    { cwd: DEMO_DIR, encoding: "utf8" }
  ).trim();
  return Number.parseFloat(out) || 0;
}

function installCursorScript() {
  const mount = () => {
    if (document.getElementById("__beatsheet_cursor")) return;
    const cursor = document.createElement("div");
    cursor.id = "__beatsheet_cursor";
    cursor.innerHTML =
      '<svg width="26" height="26" viewBox="0 0 24 24" style="filter:drop-shadow(0 2px 5px rgba(0,0,0,0.7))"><path d="M4.5 2.5L19 10.2l-6.3 2.1-2.5 6.2z" fill="#F7F8F8" stroke="#08090A" stroke-width="1.35" stroke-linejoin="round"/></svg>';
    cursor.style.cssText =
      "position:fixed;left:720px;top:400px;z-index:2147483647;pointer-events:none;transform:translate(-3px,-2px);transition:opacity 120ms ease;";
    document.documentElement.appendChild(cursor);

    // Keep compositor emitting steady frames so WebM timestamps stay locked to wall clock
    const keepAlive = document.createElement("div");
    keepAlive.style.cssText =
      "position:fixed;right:0;bottom:0;width:1px;height:1px;pointer-events:none;z-index:1;background:#fff;";
    document.documentElement.appendChild(keepAlive);
    let tick = 0;
    const pulse = () => {
      tick = (tick + 1) % 2;
      keepAlive.style.opacity = tick ? "0.01" : "0.02";
      requestAnimationFrame(pulse);
    };
    requestAnimationFrame(pulse);

    window.addEventListener(
      "mousemove",
      (e) => {
        cursor.style.left = `${e.clientX}px`;
        cursor.style.top = `${e.clientY}px`;
      },
      true
    );

    window.addEventListener(
      "mousedown",
      (e) => {
        const ring = document.createElement("div");
        ring.style.cssText = `position:fixed;left:${e.clientX}px;top:${e.clientY}px;width:14px;height:14px;border-radius:999px;border:2px solid rgba(147,197,253,0.95);transform:translate(-50%,-50%) scale(0.7);opacity:0.95;pointer-events:none;z-index:2147483646;transition:transform 320ms cubic-bezier(0.22,1,0.36,1),opacity 320ms ease;`;
        document.documentElement.appendChild(ring);
        requestAnimationFrame(() => {
          ring.style.transform = "translate(-50%,-50%) scale(2.8)";
          ring.style.opacity = "0";
        });
        setTimeout(() => ring.remove(), 360);
      },
      true
    );
  };
  if (document.documentElement) mount();
  else window.addEventListener("DOMContentLoaded", mount);
}

function createPointer(page, startX = 720, startY = 400) {
  let curX = startX;
  let curY = startY;

  const easeInOutCubic = (t) =>
    t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

  async function jump(x, y) {
    curX = x;
    curY = y;
    await page.mouse.move(x, y, { steps: 1 });
  }

  async function glideToPoint(targetX, targetY, durationMs = 680) {
    const startTime = Date.now();
    const fromX = curX;
    const fromY = curY;
    const frames = Math.max(18, Math.round(durationMs / 20));
    for (let i = 1; i <= frames; i += 1) {
      const progress = easeInOutCubic(i / frames);
      const nx = fromX + (targetX - fromX) * progress;
      const ny = fromY + (targetY - fromY) * progress;
      await page.mouse.move(nx, ny, { steps: 1 });
      const targetElapsed = (durationMs * i) / frames;
      const remaining = targetElapsed - (Date.now() - startTime);
      if (remaining > 2) await sleep(remaining);
    }
    curX = targetX;
    curY = targetY;
  }

  async function moveTo(
    locator,
    { durationMs = 680, pauseMs = 180, offsetX = 0, offsetY = 0 } = {}
  ) {
    await locator.waitFor({ state: "visible", timeout: 15000 });
    const box = await locator.boundingBox();
    if (!box) throw new Error("Locator had no bounding box");
    const cx = box.x + box.width / 2 + offsetX;
    const cy = box.y + box.height / 2 + offsetY;
    await glideToPoint(cx, cy, durationMs);
    if (pauseMs > 0) await sleep(pauseMs);
    return { cx, cy, box };
  }

  async function click(locator, opts = {}) {
    const { cx, cy, box } = await moveTo(locator, opts);
    await page.mouse.click(cx, cy);
    if ((opts.afterMs ?? 380) > 0) await sleep(opts.afterMs ?? 380);
    return box;
  }

  async function typeText(text, { charDelayMs = 26 } = {}) {
    for (const ch of text) {
      await page.keyboard.type(ch, { delay: 0 });
      await sleep(charDelayMs);
    }
  }

  return { jump, glideToPoint, moveTo, click, typeText };
}

async function trpcMutate(request, procedure, input) {
  const res = await request.post(`${WEB_URL}/trpc/${procedure}`, {
    headers: { "content-type": "application/json" },
    data: JSON.stringify(input)
  });
  const text = await res.text();
  if (!res.ok()) {
    throw new Error(`tRPC ${procedure} failed (${res.status()}): ${text}`);
  }
  const parsed = JSON.parse(text);
  return parsed?.result?.data;
}

async function uploadAsset(request, { filePath, name, mimeType, projectId }) {
  const res = await request.post(`${WEB_URL}/api/assets`, {
    multipart: {
      json: JSON.stringify({
        name,
        content_type: mimeType,
        project_id: projectId
      }),
      file: {
        name,
        mimeType,
        buffer: fs.readFileSync(filePath)
      }
    }
  });
  const text = await res.text();
  if (!res.ok()) {
    throw new Error(`Upload ${name} failed (${res.status()}): ${text}`);
  }
  return JSON.parse(text);
}

/**
 * Prepare cropped portrait for Woman + 6 trimmed MP4 shot clips from film.mp4.
 */
function prepareMediaSlices() {
  const sliceDir = path.join(RAW_DIR, "slices");
  fs.mkdirSync(sliceDir, { recursive: true });

  // Clean cropped portrait of the woman from 02-dry.jpg
  const womanCrop = path.join(sliceDir, "woman-ref.jpg");
  if (!fs.existsSync(womanCrop)) {
    ffmpeg([
      "-i",
      path.join(LAUNDRY_DIR, "02-dry.jpg"),
      "-vf",
      "crop=iw*0.58:ih*0.72:iw*0.36:ih*0.10",
      "-q:v",
      "2",
      womanCrop
    ]);
  }

  // Trim 6 short MP4 clips matching the film beats (30fps)
  const ranges = [
    ["clip-01.mp4", 0, 1.67],
    ["clip-02.mp4", 1.67, 3.45],
    ["clip-03.mp4", 5.13, 3.16],
    ["clip-04.mp4", 8.3, 1.0],
    ["clip-05.mp4", 9.3, 3.2],
    ["clip-06.mp4", 12.5, 2.5]
  ];
  const clips = [];
  for (const [name, start, dur] of ranges) {
    const outPath = path.join(sliceDir, name);
    if (!fs.existsSync(outPath)) {
      ffmpeg([
        "-ss",
        start.toFixed(2),
        "-i",
        path.join(LAUNDRY_DIR, "film.mp4"),
        "-t",
        dur.toFixed(2),
        "-c:v",
        "libx264",
        "-preset",
        "fast",
        "-crf",
        "20",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        "-an",
        outPath
      ]);
    }
    clips.push(outPath);
  }
  return { womanCrop, clips };
}

/**
 * Seed a fresh Midnight Laundry project with real entities, stills, clips,
 * and storyboards at each stage of the workflow.
 */
async function seedMidnightLaundry(request) {
  const { womanCrop, clips } = prepareMediaSlices();

  // Reset disposable backend to a clean state so our project is fresh.
  const resetRes = await request.post(`${WEB_URL}/api/test/reset`).catch(() => null);
  if (resetRes && resetRes.ok()) {
    console.log("[seed] reset disposable backend");
  }

  const projectId = "proj-midnight-laundry";
  const project = await trpcMutate(request, "projects.create", {
    id: projectId,
    name: "Midnight Laundry",
    kind: "film"
  });
  console.log(`[seed] project ready: ${project.id} (${project.name})`);

  // Upload 4 Project References & tag as nodetool_entity
  const entitySpecs = [
    {
      key: "woman",
      filePath: womanCrop,
      fileName: "woman_ref.jpg",
      kind: "character",
      name: "Woman",
      descriptor:
        "Young Japanese woman with a sharp black bob, metallic silver bomber jacket, and glossy cherry-red rubber boots."
    },
    {
      key: "laundromat",
      filePath: path.join(LAUNDRY_DIR, "02-dry.jpg"),
      fileName: "laundromat_ref.jpg",
      kind: "location",
      name: "2 a.m. Laundromat",
      descriptor:
        "Empty 2 a.m. Tokyo coin laundromat with mint-green fluorescent ceiling lamps, checkered tile floor, and yellow plastic bench."
    },
    {
      key: "washer",
      filePath: path.join(LAUNDRY_DIR, "01-wave.jpg"),
      fileName: "washer_ref.jpg",
      kind: "prop",
      name: "Chrome Washer",
      descriptor:
        "Industrial stainless-steel front-loading washing machine with a deep blue ocean wave curling inside the glass drum."
    },
    {
      key: "style",
      filePath: path.join(LAUNDRY_DIR, "04-spill.jpg"),
      fileName: "style_ref.jpg",
      kind: "style",
      name: "35mm Mint Flash",
      descriptor:
        "Deadpan Japanese fashion editorial on 35mm film, locked-off compositions, cool mint fluorescence, subtle film grain."
    }
  ];

  const entityIds = {};
  for (const spec of entitySpecs) {
    const asset = await uploadAsset(request, {
      filePath: spec.filePath,
      name: spec.fileName,
      mimeType: "image/jpeg",
      projectId
    });
    await trpcMutate(request, "assets.update", {
      id: asset.id,
      metadata: {
        nodetool_entity: {
          kind: spec.kind,
          name: spec.name,
          descriptor: spec.descriptor
        }
      }
    });
    entityIds[spec.key] = asset.id;
    console.log(`[seed] entity ${spec.name} -> ${asset.id}`);
  }

  // Upload 6 shot stills and 6 shot clips
  const stillFiles = [
    "01-wave.jpg",
    "02-dry.jpg",
    "03-door.jpg",
    "04-spill.jpg",
    "05-flood.jpg",
    "06-whirlpool.jpg"
  ];
  const stillAssets = [];
  const clipAssets = [];
  for (let i = 0; i < stillFiles.length; i += 1) {
    const still = await uploadAsset(request, {
      filePath: path.join(LAUNDRY_DIR, stillFiles[i]),
      name: stillFiles[i],
      mimeType: "image/jpeg",
      projectId
    });
    stillAssets.push(still);

    const clip = await uploadAsset(request, {
      filePath: clips[i],
      name: `shot_0${i + 1}.mp4`,
      mimeType: "video/mp4",
      projectId
    });
    clipAssets.push(clip);
  }
  console.log(`[seed] uploaded ${stillAssets.length} stills + ${clipAssets.length} clips`);

  const allEntityIds = [
    entityIds.woman,
    entityIds.laundromat,
    entityIds.washer,
    entityIds.style
  ];

  const brief =
    "2 a.m. in an empty Tokyo laundromat. A woman in red boots sits calmly as an ocean wave swells inside a chrome washing machine until the door swings open on its own.";

  const beatDefs = [
    {
      id: "beat_01",
      shotId: "shot_01",
      label: "Hook",
      slug: "Ocean in the drum",
      line: "An ocean wave curls inside the Chrome Washer drum.",
      duration: 2,
      entities: [entityIds.washer, entityIds.style],
      camera: { framing: "Close-up", movement: "Locked off" }
    },
    {
      id: "beat_02",
      shotId: "shot_02",
      label: "Setup",
      slug: "She leans in",
      line: "Woman leans forward on the bench in 2 a.m. Laundromat.",
      duration: 3,
      entities: [entityIds.woman, entityIds.laundromat],
      camera: { framing: "Wide", movement: "Locked off" }
    },
    {
      id: "beat_03",
      shotId: "shot_03",
      label: "Break",
      slug: "The door opens",
      line: "Woman pulls the Chrome Washer latch and cracks the door.",
      duration: 3,
      entities: [entityIds.woman, entityIds.washer],
      camera: { framing: "Medium wide", movement: "Locked off" }
    },
    {
      id: "beat_04",
      shotId: "shot_04",
      label: "Spill",
      slug: "Water spills out",
      line: "Seawater bursts across the tile around her red boots in 35mm Mint Flash.",
      duration: 2,
      entities: [entityIds.style],
      camera: { framing: "Low angle", movement: "Locked off" }
    },
    {
      id: "beat_05",
      shotId: "shot_05",
      label: "Flood",
      slug: "The basket floats",
      line: "Woman stays seated in 2 a.m. Laundromat as a laundry basket floats past.",
      duration: 3,
      entities: [entityIds.woman, entityIds.laundromat],
      camera: { framing: "Wide", movement: "Locked off" }
    },
    {
      id: "beat_06",
      shotId: "shot_06",
      label: "Loop",
      slug: "The whirlpool",
      line: "Overhead whirlpool drains into the checkered tile in 35mm Mint Flash.",
      duration: 3,
      entities: [entityIds.style],
      camera: { framing: "Overhead", movement: "Locked off" }
    }
  ];

  const beats = beatDefs.map((b) => ({
    id: b.id,
    label: b.label,
    line: b.line,
    duration_seconds: b.duration,
    entity_ids: b.entities,
    shot_id: b.shotId
  }));

  const shots = beatDefs.map((b, i) => ({
    type: "shot",
    id: b.shotId,
    index: i,
    slug: b.slug,
    action: b.line,
    duration_seconds: b.duration,
    status: "clip_ready",
    camera: b.camera,
    keyframe: {
      type: "image",
      asset_id: stillAssets[i].id,
      uri: `asset://${stillAssets[i].id}`
    },
    clip: {
      type: "video",
      asset_id: clipAssets[i].id,
      uri: `asset://${clipAssets[i].id}`
    }
  }));

  // Board 1: Guided Setup starting at Step 1 (Idea)
  const setupIdeaBoard = await trpcMutate(request, "storyboards.create", {
    id: "sb-midnight-setup-idea",
    name: "Midnight Laundry — Setup",
    projectId,
    document: {
      screenplay: null,
      shots: [],
      brief: "",
      style: "35mm Japanese fashion editorial, mint fluorescent light",
      entityIds: allEntityIds,
      aspectRatio: "16:9",
      setupStage: "idea",
      genre: "film",
      directorModel: null,
      imageModel: null,
      videoModel: null,
      setupShotCount: 6
    }
  });

  // Board 2: Guided Setup at Step 2 (Beat Sheet) ready to advance to Step 3 (References)
  const setupBeatsBoard = await trpcMutate(request, "storyboards.create", {
    id: "sb-midnight-setup-beats",
    name: "Midnight Laundry — Outline",
    projectId,
    document: {
      screenplay: null,
      shots: [],
      brief,
      style: "35mm Japanese fashion editorial, mint fluorescent light",
      entityIds: allEntityIds,
      aspectRatio: "16:9",
      setupStage: "beats",
      genre: "film",
      directorModel: null,
      imageModel: null,
      videoModel: null,
      setupShotCount: 6,
      beats: beats.map(({ shot_id: _s, ...rest }) => rest)
    }
  });

  // Board 3: Complete Midnight Laundry Storyboard (Beat Sheet + Board + Cut)
  const mainBoard = await trpcMutate(request, "storyboards.create", {
    id: "sb-midnight-laundry",
    name: "Midnight Laundry — Film",
    projectId,
    document: {
      screenplay: {
        type: "screenplay",
        id: "sp-midnight-laundry",
        title: "Midnight Laundry",
        shots,
        genre: "film"
      },
      shots,
      brief,
      style: "35mm Japanese fashion editorial, mint fluorescent light",
      entityIds: allEntityIds,
      aspectRatio: "16:9",
      setupStage: "done",
      genre: "film",
      directorModel: null,
      imageModel: null,
      videoModel: null,
      setupShotCount: 6,
      beats
    }
  });

  console.log(
    `[seed] storyboards ready: ${setupIdeaBoard.id}, ${setupBeatsBoard.id}, ${mainBoard.id}`
  );
  return { projectId, entityIds, setupIdeaBoard, setupBeatsBoard, mainBoard };
}

function transcodeTrimmed(rawWebm, outMp4, startSec, endSec) {
  const duration = Math.max(2, endSec - startSec);
  ffmpeg([
    "-ss",
    startSec.toFixed(3),
    "-i",
    rawWebm,
    "-t",
    duration.toFixed(3),
    "-r",
    "30",
    "-vf",
    "scale=1440:900:flags=lanczos",
    "-c:v",
    "libx264",
    "-preset",
    "medium",
    "-crf",
    "16",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    "-an",
    outMp4
  ]);
  return ffprobeDuration(outMp4) || duration;
}

async function openProjectAndBoard(page, projectName, boardName) {
  await page.goto(WEB_URL, { waitUntil: "domcontentloaded" });
  const projectBtn = page
    .locator("button.selector-menu-button, button.selector-button")
    .first();
  await projectBtn.waitFor({ state: "visible", timeout: 30000 });
  await page.waitForLoadState("networkidle").catch(() => {});
  await sleep(600);

  // Dismiss any one-time dialogs if present
  const noThanks = page.getByRole("button", { name: /^no thanks$/i });
  if (await noThanks.isVisible().catch(() => false)) {
    await noThanks.click().catch(() => {});
    await sleep(250);
  }

  // Open project selector menu and switch to Midnight Laundry, verifying the active project label updates
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const activeProject = page
      .locator(".selector-button, button")
      .filter({ hasText: new RegExp(`^${projectName}$`) })
      .first();
    if (await activeProject.isVisible().catch(() => false)) {
      const box = await activeProject.boundingBox().catch(() => null);
      if (box && box.y < 50 && box.x < 300) {
        break;
      }
    }
    await projectBtn.click();
    const menu = page.locator('[role="menu"], .MuiPopover-paper').last();
    await menu.waitFor({ state: "visible", timeout: 10000 });
    const menuItem = menu.getByText(projectName, { exact: true }).first();
    await menuItem.waitFor({ state: "visible", timeout: 10000 });
    await menuItem.click();
    await sleep(1000);
  }

  // Open Docs view and wait until the Documents page is actually active
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const docsBtn = page.getByRole("button", { name: /^Docs$/i }).first();
    await docsBtn.waitFor({ state: "visible", timeout: 10000 });
    await docsBtn.click();
    const visible = await page
      .getByText(boardName, { exact: true })
      .last()
      .waitFor({ state: "visible", timeout: 5000 })
      .then(() => true)
      .catch(() => false);
    if (visible) {
      break;
    }
    await sleep(500);
  }

  // Open the target storyboard card from the Documents list
  const boardItem = page.getByText(boardName, { exact: true }).last();
  await boardItem.waitFor({ state: "visible", timeout: 10000 });
  await boardItem.click();
  await sleep(1000);

  // Close floating chat panel if open so the storyboard occupies the full canvas
  if (await page.getByText("New conversation").isVisible().catch(() => false)) {
    const closeChat = page
      .getByRole("button", { name: /close chat|close panel|close/i })
      .first();
    if (await closeChat.isVisible().catch(() => false)) {
      await closeChat.click().catch(() => {});
      await sleep(300);
    }
  }
}

async function recordClip(browser, name, fn) {
  const ctx = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 1,
    colorScheme: "dark",
    recordVideo: { dir: RAW_DIR, size: VIEWPORT }
  });
  await ctx.addInitScript(installCursorScript);
  const page = await ctx.newPage();
  const video = page.video();
  const startedAt = Date.now();
  const marks = {};
  const mark = (label) => {
    marks[label] = (Date.now() - startedAt) / 1000;
  };

  let trimStartSec = 0;
  let trimEndSec = 0;
  try {
    const result = await fn(page, mark, () => (Date.now() - startedAt) / 1000);
    trimStartSec = result.startSec;
    trimEndSec = result.endSec;
  } finally {
    await page.close();
    await ctx.close();
  }

  const rawPath = await video.path();
  const rawDur = ffprobeDuration(rawPath);
  const activeDur = Math.max(2, trimEndSec - trimStartSec);
  // Anchor trim to the end of the WebM (last activeDur seconds) so startup delays never shift the window
  const safeStart = Math.max(0, rawDur - activeDur - 0.15);
  const outMp4 = path.join(CAST_DIR, `${name}.mp4`);
  const durationSec = transcodeTrimmed(
    rawPath,
    outMp4,
    safeStart,
    safeStart + activeDur
  );
  const relativeMarks = {};
  for (const [k, v] of Object.entries(marks)) {
    relativeMarks[k] = Number(Math.max(0, v - trimStartSec).toFixed(3));
  }
  console.log(
    `[record] ${name}.mp4 -> ${durationSec.toFixed(2)}s (raw=${rawDur.toFixed(2)}s, trimmed ${safeStart.toFixed(2)}..${(safeStart + activeDur).toFixed(2)})`
  );
  return { file: `${name}.mp4`, durationSec, marks: relativeMarks };
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  let seed = null;
  if (process.env.SKIP_SEED !== "1") {
    const seedCtx = await browser.newContext();
    seed = await seedMidnightLaundry(seedCtx.request);
    await seedCtx.close();
  }

  const metrics = fs.existsSync(METRICS_PATH)
    ? JSON.parse(fs.readFileSync(METRICS_PATH, "utf8"))
    : { clips: {} };

  // ── Clip 1a: Guided Setup Step 1 (Idea -> Write beat sheet) ──────────────
  if (!ONLY || ONLY.has("clip-01a-idea")) {
    metrics.clips["clip-01a-idea"] = await recordClip(
      browser,
      "clip-01a-idea",
      async (page, mark, now) => {
        await openProjectAndBoard(
          page,
          "Midnight Laundry",
          "Midnight Laundry — Setup"
        );
        // Wait specifically for Step 1 Idea's "1. Idea" stepper + "Write beat sheet" button
        await page
          .getByText("1. Idea", { exact: true })
          .first()
          .waitFor({ state: "visible", timeout: 15000 });
        const writeBtn = page
          .getByRole("button", { name: /write beat sheet/i })
          .first();
        await writeBtn.waitFor({ state: "visible", timeout: 15000 });
        const textarea = page
          .getByPlaceholder(/one sentence is enough/i)
          .first();
        await textarea.waitFor({ state: "visible", timeout: 15000 });
        await sleep(500);

        const ptr = createPointer(page, 640, 420);
        await ptr.jump(640, 420);

        const startSec = now();
        mark("idea_start");
        await sleep(450);

        await ptr.click(textarea, { durationMs: 520, afterMs: 180 });
        const briefText =
          "2 a.m. in an empty Tokyo laundromat. A woman in red boots watches an ocean wave swell inside a chrome washer until the door swings open on its own.";
        for (let i = 4; i <= briefText.length; i += 6) {
          await textarea.fill(briefText.slice(0, i));
          await sleep(60);
        }
        await textarea.fill(briefText);
        await sleep(500);

        await ptr.moveTo(writeBtn, { durationMs: 650, pauseMs: 850 });
        mark("idea_end");

        const endSec = now();
        return { startSec, endSec };
      }
    );
  }

  // ── Clip 1b: Guided Setup Step 2 (Beat Sheet) -> Step 3 (References) ─────
  if (!ONLY || ONLY.has("clip-01b-setup-beats")) {
    metrics.clips["clip-01b-setup-beats"] = await recordClip(
      browser,
      "clip-01b-setup-beats",
      async (page, mark, now) => {
        await openProjectAndBoard(
          page,
          "Midnight Laundry",
          "Midnight Laundry — Outline"
        );
        // If a prior run already advanced Outline to Step 3 (References), step back to Step 2 (Beat Sheet) first
        if (
          await page
            .getByText(/keep people and places consistent/i)
            .isVisible()
            .catch(() => false)
        ) {
          await page.getByRole("button", { name: /^back$/i }).first().click();
          await sleep(600);
        }
        await page
          .getByTestId("storyboard-beat-sheet")
          .waitFor({ state: "visible", timeout: 15000 });
        await sleep(650);

        const ptr = createPointer(page, 640, 320);
        await ptr.jump(640, 320);

        const startSec = now();
        mark("setup_beats_ready");
        // Let the viewer read the generated Beat Sheet + locked Project References
        await sleep(1100);

        // Glide across HOOK and FLOOD rows so the right-hand references visibly cross-highlight
        const hookRow = page.getByTestId("beat-row-0");
        if (await hookRow.isVisible().catch(() => false)) {
          await ptr.moveTo(hookRow, { durationMs: 650, pauseMs: 950 });
        }
        const floodRow = page.getByTestId("beat-row-4");
        if (await floodRow.isVisible().catch(() => false)) {
          await ptr.moveTo(floodRow, { durationMs: 700, pauseMs: 1100 });
        }

        // Advance to Step 3 · References
        const refsBtn = page
          .getByRole("button", { name: /set up references/i })
          .first();
        await refsBtn.waitFor({ state: "visible", timeout: 10000 });
        await ptr.click(refsBtn, { durationMs: 720, afterMs: 1000 });
        mark("setup_refs_ready");

        // Wait for References heading, then show real interaction on the References library
        const createBtn = page
          .getByRole("button", { name: /create storyboard/i })
          .first();
        await createBtn.waitFor({ state: "visible", timeout: 10000 });
        await sleep(750);

        // Scroll the reference library smoothly so Locations, Props, and Styles come into view
        const scrollBox = await page.evaluate(() => {
          const candidates = Array.from(document.querySelectorAll("div, main, section"));
          let best = null;
          let bestOverflow = 0;
          for (const el of candidates) {
            const overflow = el.scrollHeight - el.clientHeight;
            const style = getComputedStyle(el);
            if (
              overflow > bestOverflow &&
              (style.overflowY === "auto" || style.overflowY === "scroll")
            ) {
              bestOverflow = overflow;
              best = el;
            }
          }
          if (!best) return null;
          best.setAttribute("data-demo-refs-scroll", "1");
          return { maxScroll: bestOverflow };
        });

        // Move pointer into the library grid and scroll smoothly all the way down to reveal Locations, Props, and Styles
        await ptr.glideToPoint(300, 520, 520);
        await sleep(250);
        if (scrollBox && scrollBox.maxScroll > 40) {
          const targetScroll = scrollBox.maxScroll;
          const steps = 32;
          for (let s = 1; s <= steps; s += 1) {
            const t = s / steps;
            const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
            const y = Math.round(targetScroll * eased);
            await page.evaluate((top) => {
              const el = document.querySelector('[data-demo-refs-scroll="1"]');
              if (el) el.scrollTop = top;
            }, y);
            await sleep(42);
          }
          await sleep(600);

          // Interact with Chrome Washer card (toggle off then back on) so the viewer sees locking/selection in action
          const washerCard = page
            .getByText("Chrome Washer", { exact: true })
            .first();
          if (await washerCard.isVisible().catch(() => false)) {
            await ptr.click(washerCard, { durationMs: 600, afterMs: 650 });
            await ptr.click(washerCard, { durationMs: 260, afterMs: 750 });
          }

          // Smoothly scroll back up to show Characters + Locations before Create storyboard
          for (let s = 1; s <= 20; s += 1) {
            const t = s / 20;
            const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
            const y = Math.round(targetScroll * (1 - eased));
            await page.evaluate((top) => {
              const el = document.querySelector('[data-demo-refs-scroll="1"]');
              if (el) el.scrollTop = top;
            }, y);
            await sleep(34);
          }
          await sleep(400);
        }

        // Glide to "Create storyboard" button and pause so viewer sees the handoff
        await ptr.moveTo(createBtn, { durationMs: 680, pauseMs: 950 });
        mark("setup_refs_done");

        const endSec = now();
        return { startSec, endSec };
      }
    );
  }

  // ── Clip 2: Real Beat Sheet + Project References (hover, pin, inline edit) ─
  if (!ONLY || ONLY.has("clip-02-beatsheet")) {
    metrics.clips["clip-02-beatsheet"] = await recordClip(
      browser,
      "clip-02-beatsheet",
      async (page, mark, now) => {
        await openProjectAndBoard(
          page,
          "Midnight Laundry",
          "Midnight Laundry — Film"
        );
        // Switch to Beat Sheet tab before recording starts
        const beatTab = page
          .locator('button, [role="radio"], [role="tab"]')
          .filter({ hasText: /^Beat Sheet$/ })
          .first();
        await beatTab.waitFor({ state: "visible", timeout: 15000 });
        await beatTab.click();
        await page
          .getByTestId("storyboard-beat-sheet")
          .waitFor({ state: "visible", timeout: 15000 });
        await sleep(700);

        const ptr = createPointer(page, 480, 260);
        await ptr.jump(480, 260);

        const startSec = now();
        mark("beats_rest");
        await sleep(600);

        // 1) Hover FLOOD row (index 4) -> cross-highlights Woman + 2 a.m. Laundromat cards
        const floodRow = page.getByTestId("beat-row-4");
        await ptr.moveTo(floodRow, { durationMs: 700, pauseMs: 1200 });
        mark("beats_hover");

        // 2) Click Woman reference card -> pins filter (Woman · 3 beats)
        const womanCard = page.getByTestId(
          `beat-ref-card-${seed.entityIds.woman}`
        );
        await ptr.click(womanCard, { durationMs: 750, afterMs: 1400 });
        mark("beats_pin");

        // 3) Click Woman card again to unpin
        await ptr.click(womanCard, { durationMs: 360, afterMs: 500 });

        // 4) Click BREAK row (index 2) to open real inline editor
        const breakRow = page.getByTestId("beat-row-2");
        await ptr.click(breakRow, { durationMs: 700, afterMs: 550 });
        const editor = page.getByTestId("beat-editor-2");
        await editor.waitFor({ state: "visible", timeout: 10000 });
        mark("beats_editor_open");

        // Click + duration stepper (3s -> 4s)
        const longerBtn = editor
          .getByRole("button", { name: /one second longer/i })
          .first();
        await ptr.click(longerBtn, { durationMs: 550, afterMs: 400 });

        // Edit the beat line inline (clear cleanly first so no old text remains)
        const descField = editor.locator("textarea").first();
        await ptr.click(descField, { durationMs: 500, afterMs: 150 });
        await descField.fill("");
        const editedLine =
          "Chrome Washer door swings open on its own while Woman stays seated.";
        for (let i = 0; i < editedLine.length; i += 4) {
          await page.keyboard.insertText(editedLine.slice(i, i + 4));
          await sleep(40);
        }
        await sleep(450);

        // Click Done
        const doneBtn = editor.getByRole("button", { name: /^done$/i }).first();
        await ptr.click(doneBtn, { durationMs: 550, afterMs: 900 });
        mark("beats_edited");

        // Give debounced save time to persist to backend before closing
        await sleep(1100);
        const endSec = now();
        return { startSec, endSec };
      }
    );
  }

  // ── Clip 3: Live Sync (Beat Sheet <-> Board) ─────────────────────────────
  if (!ONLY || ONLY.has("clip-03-livesync")) {
    metrics.clips["clip-03-livesync"] = await recordClip(
      browser,
      "clip-03-livesync",
      async (page, mark, now) => {
        await openProjectAndBoard(
          page,
          "Midnight Laundry",
          "Midnight Laundry — Film"
        );
        // Start on Beat Sheet showing our edited BREAK beat (4s)
        const beatTab = page
          .locator('button, [role="radio"], [role="tab"]')
          .filter({ hasText: /^Beat Sheet$/ })
          .first();
        await beatTab.waitFor({ state: "visible", timeout: 15000 });
        await beatTab.click();
        await page
          .getByTestId("storyboard-beat-sheet")
          .waitFor({ state: "visible", timeout: 15000 });
        await sleep(600);

        const ptr = createPointer(page, 620, 380);
        await ptr.jump(620, 380);

        const startSec = now();
        mark("sync_start_beats");
        await sleep(750);

        // Switch to Board tab -> show Shot 3 already updated to 4s + new line!
        const boardTab = page
          .locator('button, [role="radio"], [role="tab"]')
          .filter({ hasText: /^Board$/ })
          .first();
        await ptr.click(boardTab, { durationMs: 650, afterMs: 1400 });
        mark("sync_board_visible");

        // Switch to Stills view for crisp shot cards and hover Shot 3 to highlight the synced 4s shot
        const stillsBtn = page
          .getByRole("button", { name: /^stills$/i })
          .first();
        if (await stillsBtn.isVisible().catch(() => false)) {
          await stillsBtn.click();
          await sleep(450);
        }

        const shot3 = page
          .locator('[aria-label*="Shot 3"], [aria-label*="The door opens"]')
          .first();
        if (await shot3.isVisible().catch(() => false)) {
          await ptr.moveTo(shot3, { durationMs: 700, pauseMs: 900 });
          const editBtn = shot3
            .getByRole("button", { name: /edit/i })
            .first();
          if (await editBtn.isVisible().catch(() => false)) {
            await ptr.click(editBtn, { durationMs: 420, afterMs: 1000 });
          } else {
            await ptr.click(shot3, { durationMs: 320, afterMs: 1000 });
          }
        }
        mark("sync_shot_open");

        // If ShotEditPanel opened, bump duration 4 -> 5 and return to Beat Sheet!
        const editPanel = page.getByTestId("shot-edit-panel");
        if (await editPanel.isVisible().catch(() => false)) {
          const durInput = editPanel
            .locator('input[type="number"], input[aria-label*="duration" i]')
            .first();
          if (await durInput.isVisible().catch(() => false)) {
            await ptr.click(durInput, { durationMs: 550, afterMs: 150 });
            await durInput.fill("5");
            await durInput.press("Enter");
            await sleep(500);
          }
          const closeBtn = editPanel
            .getByRole("button", { name: /back|close|board|done/i })
            .first();
          if (await closeBtn.isVisible().catch(() => false)) {
            await ptr.click(closeBtn, { durationMs: 550, afterMs: 700 });
          } else {
            await page.keyboard.press("Escape");
            await sleep(600);
          }
        }

        // Switch back to Beat Sheet -> BREAK now shows synced 5s!
        await ptr.click(beatTab, { durationMs: 650, afterMs: 1400 });
        mark("sync_back_to_beats");
        await sleep(900);

        const endSec = now();
        return { startSec, endSec };
      }
    );
  }

  // ── Clip 4: On-the-Fly Embedded Cut Timeline ─────────────────────────────
  if (!ONLY || ONLY.has("clip-04-cut")) {
    metrics.clips["clip-04-cut"] = await recordClip(
      browser,
      "clip-04-cut",
      async (page, mark, now) => {
        await openProjectAndBoard(
          page,
          "Midnight Laundry",
          "Midnight Laundry — Film"
        );
        await sleep(800);

        const ptr = createPointer(page, 640, 320);
        await ptr.jump(640, 320);

        const startSec = now();
        mark("cut_board_before");
        await sleep(550);

        // Click the real Cut tab -> creates linked timeline on the fly!
        const cutTab = page
          .locator('button, [role="radio"], [role="tab"]')
          .filter({ hasText: /^Cut$/ })
          .first();
        await cutTab.waitFor({ state: "visible", timeout: 15000 });
        await ptr.click(cutTab, { durationMs: 650, afterMs: 400 });

        const cutTimeline = page.getByTestId("storyboard-cut-timeline");
        await cutTimeline.waitFor({ state: "visible", timeout: 20000 });
        // Give embedded TimelineEditor a beat to hydrate tracks & monitor
        await sleep(1600);
        mark("cut_loaded");

        // Move to the timeline play button (or press Space) to play the real Midnight Laundry film!
        const playBtn = cutTimeline
          .getByRole("button", { name: /^play$/i })
          .first();
        if (await playBtn.isVisible().catch(() => false)) {
          await ptr.click(playBtn, { durationMs: 650, afterMs: 3600 });
        } else {
          await page.keyboard.press("Space");
          await sleep(3600);
        }
        mark("cut_playing");

        // Hover Sync shots button to highlight the live link controls
        const syncBtn = cutTimeline
          .getByRole("button", { name: /sync shots/i })
          .first();
        if (await syncBtn.isVisible().catch(() => false)) {
          await ptr.moveTo(syncBtn, { durationMs: 650, pauseMs: 900 });
        }
        mark("cut_end");

        const endSec = now();
        return { startSec, endSec };
      }
    );
  }

  fs.writeFileSync(METRICS_PATH, `${JSON.stringify(metrics, null, 2)}\n`);
  console.log(`[record] wrote ${METRICS_PATH}`);
  await browser.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
