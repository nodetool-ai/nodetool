/**
 * Captures `clip-01b-setup-beats.mp4` showing the authentic Guided Setup flow:
 *   Step 2 (2. Beat Sheet) with no references locked yet
 *   -> click "Set up references"
 *   -> Step 3 (3. References) with an empty library
 *   -> click "Find references" (discovers Woman, 2 a.m. Laundromat, Chrome Washer from the beat sheet)
 *   -> click "Create Woman", "Create 2 a.m. Laundromat", "Create Chrome Washer"
 *   -> watch each reference get created into the real library and auto-selected
 *   -> glide to "Create storyboard".
 *
 * Usage (while serveApp.ts is running on :3016 / :7796):
 *   BEAT_SHEET_WEB_URL=http://127.0.0.1:3016 node demo/scripts/record-step2-3-guided.mjs
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decode as msgpackDecode, encode as msgpackEncode } from "@msgpack/msgpack";
import { chromium } from "playwright";

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEMO_DIR = path.resolve(CURRENT_DIR, "..");
const CAST_DIR = path.join(DEMO_DIR, "public/casts/beat-sheet-demo");
const RAW_DIR = path.join(DEMO_DIR, ".tmp/beat-sheet-demo-raw");
const LAUNDRY_DIR = path.join(DEMO_DIR, "public/casts/heroflow/laundry");
const METRICS_PATH = path.join(
  DEMO_DIR,
  "src/beatsheetdemo/recordedMetrics.json"
);

const WEB_URL = process.env.BEAT_SHEET_WEB_URL ?? "http://127.0.0.1:3016";
const VIEWPORT = { width: 1440, height: 900 };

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

  async function glideToPoint(targetX, targetY, durationMs = 620) {
    const startTime = Date.now();
    const fromX = curX;
    const fromY = curY;
    const frames = Math.max(16, Math.round(durationMs / 20));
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

  async function moveTo(locator, { durationMs = 620, pauseMs = 160 } = {}) {
    await locator.waitFor({ state: "visible", timeout: 15000 });
    const box = await locator.boundingBox();
    if (!box) throw new Error("Locator had no bounding box");
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await glideToPoint(cx, cy, durationMs);
    if (pauseMs > 0) await sleep(pauseMs);
    return { cx, cy, box };
  }

  async function click(locator, opts = {}) {
    const { cx, cy, box } = await moveTo(locator, opts);
    await page.mouse.click(cx, cy);
    if ((opts.afterMs ?? 350) > 0) await sleep(opts.afterMs ?? 350);
    return box;
  }

  return { jump, glideToPoint, moveTo, click };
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
  return JSON.parse(text)?.result?.data;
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

function ensureWomanCrop() {
  const sliceDir = path.join(RAW_DIR, "slices");
  fs.mkdirSync(sliceDir, { recursive: true });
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
  return womanCrop;
}

async function seedGuidedProject(request) {
  const womanCrop = ensureWomanCrop();
  await request.post(`${WEB_URL}/api/test/reset`).catch(() => null);

  const projectId = "proj-midnight-guided";
  await trpcMutate(request, "projects.create", {
    id: projectId,
    name: "Midnight Laundry",
    kind: "film"
  });

  // Upload 3 raw UNTAGGED image assets (not entities yet — Step 3 will create entities from them!)
  const womanAsset = await uploadAsset(request, {
    filePath: womanCrop,
    name: "generated_woman_ref.jpg",
    mimeType: "image/jpeg",
    projectId
  });
  const laundromatAsset = await uploadAsset(request, {
    filePath: path.join(LAUNDRY_DIR, "02-dry.jpg"),
    name: "generated_laundromat_ref.jpg",
    mimeType: "image/jpeg",
    projectId
  });
  const washerAsset = await uploadAsset(request, {
    filePath: path.join(LAUNDRY_DIR, "01-wave.jpg"),
    name: "generated_washer_ref.jpg",
    mimeType: "image/jpeg",
    projectId
  });

  const brief =
    "2 a.m. in an empty Tokyo laundromat. A woman in red boots sits calmly as an ocean wave swells inside a chrome washing machine until the door swings open on its own.";

  const beats = [
    {
      id: "beat_01",
      label: "Hook",
      line: "An ocean wave curls inside the Chrome Washer drum.",
      duration_seconds: 2
    },
    {
      id: "beat_02",
      label: "Setup",
      line: "Woman leans forward on the bench in 2 a.m. Laundromat.",
      duration_seconds: 3
    },
    {
      id: "beat_03",
      label: "Break",
      line: "Chrome Washer door swings open on its own while Woman stays seated.",
      duration_seconds: 4
    },
    {
      id: "beat_04",
      label: "Spill",
      line: "Seawater bursts across the checkered tile around her red boots.",
      duration_seconds: 2
    },
    {
      id: "beat_05",
      label: "Flood",
      line: "Woman stays seated in 2 a.m. Laundromat as a laundry basket floats past.",
      duration_seconds: 3
    },
    {
      id: "beat_06",
      label: "Loop",
      line: "Overhead whirlpool drains into the checkered floor tile.",
      duration_seconds: 3
    }
  ];

  // Clean Step 2 board: 0 entityIds, 0 entities in library yet!
  await trpcMutate(request, "storyboards.create", {
    id: "sb-midnight-outline-fresh",
    name: "Midnight Laundry — Outline",
    projectId,
    document: {
      screenplay: null,
      shots: [],
      brief,
      style: "35mm Japanese fashion editorial, mint fluorescent light",
      entityIds: [],
      aspectRatio: "16:9",
      setupStage: "beats",
      genre: "film",
      directorModel: {
        type: "language_model",
        id: "test-chat-model",
        provider: "openai",
        name: "Test Chat Model"
      },
      imageModel: {
        type: "image_model",
        id: "test-image-model",
        provider: "openai",
        name: "Test Image Model"
      },
      videoModel: null,
      setupShotCount: 6,
      beats
    }
  });

  console.log("[seed-guided] ready (0 entities, 3 raw assets for Step 3 generation)");
  return {
    projectId,
    rawAssets: {
      woman: womanAsset.id,
      laundromat: laundromatAsset.id,
      washer: washerAsset.id
    }
  };
}

function installRpcStub(page, rawAssets) {
  const suggestionsPayload = {
    entities: [
      {
        name: "Woman",
        kind: "character",
        descriptor:
          "Young Japanese woman with a sharp black bob, metallic silver bomber jacket, and glossy cherry-red rubber boots.",
        reference_prompt:
          "Portrait of a young Japanese woman with a sharp black bob, silver jacket, and red rubber boots, neutral light."
      },
      {
        name: "2 a.m. Laundromat",
        kind: "location",
        descriptor:
          "Empty 2 a.m. Tokyo coin laundromat with mint-green fluorescent ceiling lamps, checkered tile floor, and yellow bench.",
        reference_prompt:
          "Empty 2 a.m. Tokyo coin laundromat with mint-green fluorescent lamps and checkered tile floor."
      },
      {
        name: "Chrome Washer",
        kind: "prop",
        descriptor:
          "Industrial stainless-steel front-loading washing machine with a deep blue ocean wave curling inside the glass drum.",
        reference_prompt:
          "Industrial stainless-steel front-loading washing machine with a blue ocean wave curling inside the drum."
      }
    ]
  };

  return page.routeWebSocket(/\/(ws|predict)(\?|$)/, (ws) => {
    console.log(`[ws-stub] attached to ${ws.url()}`);
    const server = ws.connectToServer();
    ws.onMessage(async (raw) => {
      let isBinary = false;
      let msg = null;
      try {
        if (typeof raw === "string") {
          msg = JSON.parse(raw);
        } else {
          isBinary = true;
          msg = msgpackDecode(new Uint8Array(raw));
        }
      } catch {
        server.send(raw);
        return;
      }

      const sendReply = (payload) => {
        if (isBinary) {
          ws.send(Buffer.from(msgpackEncode(payload)));
        } else {
          ws.send(JSON.stringify(payload));
        }
      };

      if (
        msg &&
        msg.command === "generate_text" &&
        msg.data?.schema_name === "storyboard_entity_suggestions"
      ) {
        console.log("[ws-stub] intercepted Find references -> returning 3 Midnight Laundry suggestions");
        await sleep(850);
        sendReply({
          type: "rpc_response",
          request_id: msg.request_id,
          result: { data: suggestionsPayload }
        });
        return;
      }

      if (msg && msg.command === "generate_media" && msg.data?.mode === "image") {
        const prompt = String(msg.data?.prompt ?? "").toLowerCase();
        const assetId =
          prompt.includes("washer") || prompt.includes("washing") || prompt.includes("drum")
            ? rawAssets.washer
            : prompt.includes("laundromat")
              ? rawAssets.laundromat
              : rawAssets.woman;
        console.log(`[ws-stub] intercepted generate_media -> returning asset ${assetId}`);
        await sleep(700);
        sendReply({
          type: "rpc_response",
          request_id: msg.request_id,
          result: { asset_ids: [assetId] }
        });
        return;
      }

      server.send(raw);
    });

    server.onMessage((raw) => {
      ws.send(raw);
    });
  });
}

async function openOutlineBoard(page) {
  await page.goto(WEB_URL, { waitUntil: "domcontentloaded" });
  const projectBtn = page
    .locator("button.selector-menu-button, button.selector-button")
    .first();
  await projectBtn.waitFor({ state: "visible", timeout: 30000 });
  await page.waitForLoadState("networkidle").catch(() => {});
  await sleep(600);

  // Dismiss any one-time welcome/onboarding modal if present
  for (let i = 0; i < 3; i += 1) {
    const dialog = page.locator(".MuiDialog-root, [role='dialog']").first();
    if (!(await dialog.isVisible().catch(() => false))) break;
    const dismissBtn = dialog
      .getByRole("button", { name: /no thanks|skip|not now|close|dismiss|later/i })
      .first();
    if (await dismissBtn.isVisible().catch(() => false)) {
      await dismissBtn.click().catch(() => {});
    } else {
      await page.keyboard.press("Escape").catch(() => {});
    }
    await sleep(350);
  }

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const activeProject = page
      .locator(".selector-button, button")
      .filter({ hasText: /^Midnight Laundry$/ })
      .first();
    if (await activeProject.isVisible().catch(() => false)) {
      const box = await activeProject.boundingBox().catch(() => null);
      if (box && box.y < 50 && box.x < 300) break;
    }
    await projectBtn.click();
    const menu = page.locator('[role="menu"], .MuiPopover-paper').last();
    await menu.waitFor({ state: "visible", timeout: 10000 });
    const item = menu.getByText("Midnight Laundry", { exact: true }).first();
    await item.waitFor({ state: "visible", timeout: 10000 });
    await item.click();
    await sleep(900);
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const docsBtn = page.getByRole("button", { name: /^Docs$/i }).first();
    await docsBtn.waitFor({ state: "visible", timeout: 10000 });
    await docsBtn.click();
    const ok = await page
      .getByText("Midnight Laundry — Outline", { exact: true })
      .last()
      .waitFor({ state: "visible", timeout: 5000 })
      .then(() => true)
      .catch(() => false);
    if (ok) break;
    await sleep(400);
  }

  await page.getByText("Midnight Laundry — Outline", { exact: true }).last().click();
  await page
    .getByTestId("storyboard-beat-sheet")
    .waitFor({ state: "visible", timeout: 15000 });
  await sleep(700);
}

async function loadOrSeedGuidedProject(request) {
  const projectId = "proj-midnight-guided";
  if (process.env.SKIP_SEED === "1") {
    const res = await request.get(
      `${WEB_URL}/trpc/assets.list?input=${encodeURIComponent(
        JSON.stringify({ project_id: projectId, page_size: 20 })
      )}`
    );
    const assets = (await res.json())?.result?.data?.assets ?? [];
    const byName = (prefix) =>
      assets.find((a) => String(a.name ?? "").includes(prefix))?.id;
    const rawAssets = {
      woman: byName("generated_woman_ref"),
      laundromat: byName("generated_laundromat_ref"),
      washer: byName("generated_washer_ref")
    };
    if (rawAssets.woman && rawAssets.laundromat && rawAssets.washer) {
      console.log("[seed-guided] reusing existing seeded project & raw assets", rawAssets);
      return { projectId, rawAssets };
    }
  }
  return seedGuidedProject(request);
}

async function main() {
  const browser = await chromium.launch({ headless: true });

  // Seed fresh project with 0 pre-existing entities (or reuse when SKIP_SEED=1)
  const seedCtx = await browser.newContext();
  const { rawAssets } = await loadOrSeedGuidedProject(seedCtx.request);
  await seedCtx.close();

  // Warm Vite + let any background tab hydration finish before recording
  const warmCtx = await browser.newContext({ viewport: VIEWPORT, colorScheme: "dark" });
  const warmPage = await warmCtx.newPage();
  await warmPage.goto(WEB_URL, { waitUntil: "domcontentloaded" });
  await warmPage
    .locator("button.selector-menu-button, button.selector-button")
    .first()
    .waitFor({ state: "visible", timeout: 30000 });
  await warmPage.waitForTimeout(2500);
  await warmCtx.close();

  // Record clip-01b-setup-beats cleanly
  const ctx = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 1,
    colorScheme: "dark",
    recordVideo: { dir: RAW_DIR, size: VIEWPORT }
  });
  await ctx.addInitScript(installCursorScript);
  const page = await ctx.newPage();
  await installRpcStub(page, rawAssets);

  const video = page.video();
  const startedAt = Date.now();
  const now = () => (Date.now() - startedAt) / 1000;
  const marks = {};
  const mark = (k) => {
    marks[k] = now();
  };

  let startSec = 0;
  let endSec = 0;

  try {
    await openOutlineBoard(page);

    const ptr = createPointer(page, 540, 320);
    await ptr.jump(540, 320);

    startSec = now();
    mark("setup_beats_ready");
    // Step 2 (2. Beat Sheet): calm hold + glide down the beat rows so viewers can read the outline (no references yet)
    await sleep(1100);
    await ptr.moveTo(page.getByTestId("beat-row-0"), { durationMs: 650, pauseMs: 850 });
    await ptr.moveTo(page.getByTestId("beat-row-2"), { durationMs: 650, pauseMs: 950 });

    // Click "Set up references" -> enters Step 3 (3. References) with an empty library
    const refsBtn = page.getByRole("button", { name: /set up references/i }).first();
    await ptr.click(refsBtn, { durationMs: 700, afterMs: 900 });
    mark("setup_refs_ready");

    // Step 3 (3. References): click "Find references" to discover references from the beat sheet
    const findBtn = page.getByRole("button", { name: /find references/i }).first();
    await findBtn.waitFor({ state: "visible", timeout: 10000 });
    await sleep(500);
    await ptr.click(findBtn, { durationMs: 650, afterMs: 250 });

    // Wait for the 3 suggested cards to land
    const createWomanBtn = page.getByRole("button", { name: /create woman/i }).first();
    await createWomanBtn.waitFor({ state: "visible", timeout: 10000 });
    mark("refs_suggested");
    await sleep(950);

    // Click Create Woman -> watch real creation spinner & portrait appear in library
    await ptr.click(createWomanBtn, { durationMs: 620, afterMs: 1100 });

    // Click Create 2 a.m. Laundromat
    const createLaundromatBtn = page
      .getByRole("button", { name: /create 2 a\.m\. laundromat/i })
      .first();
    await createLaundromatBtn.waitFor({ state: "visible", timeout: 10000 });
    await ptr.click(createLaundromatBtn, { durationMs: 520, afterMs: 1100 });

    // Click Create Chrome Washer
    const createWasherBtn = page
      .getByRole("button", { name: /create chrome washer/i })
      .first();
    await createWasherBtn.waitFor({ state: "visible", timeout: 10000 });
    await ptr.click(createWasherBtn, { durationMs: 520, afterMs: 1200 });
    mark("refs_created");

    // Scroll smoothly down briefly to show all 3 newly created references in the library
    const scrollMax = await page.evaluate(() => {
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
      if (!best) return 0;
      best.setAttribute("data-demo-refs-scroll", "1");
      return bestOverflow;
    });

    if (scrollMax > 40) {
      const target = Math.min(scrollMax, 520);
      for (let s = 1; s <= 22; s += 1) {
        const t = s / 22;
        const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
        await page.evaluate((top) => {
          const el = document.querySelector('[data-demo-refs-scroll="1"]');
          if (el) el.scrollTop = top;
        }, Math.round(target * eased));
        await sleep(36);
      }
      await sleep(950);
    }

    // Glide to "Create storyboard" button
    const createBoardBtn = page
      .getByRole("button", { name: /create storyboard/i })
      .first();
    await ptr.moveTo(createBoardBtn, { durationMs: 680, pauseMs: 900 });
    mark("setup_refs_done");

    endSec = now();
  } finally {
    await page.close();
    await ctx.close();
  }

  const rawPath = await video.path();
  const rawDur = ffprobeDuration(rawPath);
  const activeDur = Math.max(2, endSec - startSec);
  const safeStart = Math.max(0, rawDur - activeDur - 0.15);
  const outMp4 = path.join(CAST_DIR, "clip-01b-setup-beats.mp4");
  ffmpeg([
    "-ss",
    safeStart.toFixed(3),
    "-i",
    rawPath,
    "-t",
    activeDur.toFixed(3),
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
  const durationSec = ffprobeDuration(outMp4) || activeDur;
  const relMarks = {};
  for (const [k, v] of Object.entries(marks)) {
    relMarks[k] = Number(Math.max(0, v - startSec).toFixed(3));
  }

  const metrics = fs.existsSync(METRICS_PATH)
    ? JSON.parse(fs.readFileSync(METRICS_PATH, "utf8"))
    : { clips: {} };
  metrics.clips["clip-01b-setup-beats"] = {
    file: "clip-01b-setup-beats.mp4",
    durationSec,
    marks: relMarks
  };
  fs.writeFileSync(METRICS_PATH, `${JSON.stringify(metrics, null, 2)}\n`);
  console.log(
    `[record] clip-01b-setup-beats.mp4 -> ${durationSec.toFixed(2)}s (marks=${JSON.stringify(relMarks)})`
  );

  await browser.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
