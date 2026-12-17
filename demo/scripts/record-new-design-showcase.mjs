/**
 * Records the 4 Day-1 new-user task workflows for the New Design & Layout
 * Showcase video against a disposable NodeTool app
 * (`serveApp.ts --state seeded-demo`).
 *
 * Usage (while serveApp.ts is running on :3015 / :7795):
 *   SHOWCASE_WEB_URL=http://127.0.0.1:3015 node demo/scripts/record-new-design-showcase.mjs
 *
 * Optional single-flow recapture:
 *   ONLY=beat-03-reference SHOWCASE_WEB_URL=http://127.0.0.1:3015 node demo/scripts/record-new-design-showcase.mjs
 *
 * Outputs:
 *   demo/public/casts/new-design-showcase/beat-01-setup.mp4
 *   demo/public/casts/new-design-showcase/beat-02-create.mp4
 *   demo/public/casts/new-design-showcase/beat-03-reference.mp4
 *   demo/public/casts/new-design-showcase/beat-04-organize.mp4
 *   demo/src/showcase/recordedMetrics.json
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEMO_DIR = path.resolve(CURRENT_DIR, "..");
const REPO_ROOT = path.resolve(DEMO_DIR, "..");
const CAST_DIR = path.join(DEMO_DIR, "public/casts/new-design-showcase");
const RAW_DIR = path.join(DEMO_DIR, ".tmp/new-design-showcase-raw");
const METRICS_PATH = path.join(DEMO_DIR, "src/showcase/recordedMetrics.json");

const WEB_URL = process.env.SHOWCASE_WEB_URL ?? "http://127.0.0.1:3015";
const VIEWPORT = { width: 1440, height: 900 };
const ONLY = process.env.ONLY
  ? new Set(process.env.ONLY.split(",").map((s) => s.trim()))
  : null;

fs.mkdirSync(CAST_DIR, { recursive: true });
fs.mkdirSync(RAW_DIR, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function installCursorScript() {
  const mount = () => {
    if (document.getElementById("__showcase_cursor")) return;
    const cursor = document.createElement("div");
    cursor.id = "__showcase_cursor";
    cursor.innerHTML =
      '<svg width="26" height="26" viewBox="0 0 24 24" style="filter:drop-shadow(0 2px 5px rgba(0,0,0,0.7))"><path d="M4.5 2.5L19 10.2l-6.3 2.1-2.5 6.2z" fill="#F7F8F8" stroke="#08090A" stroke-width="1.35" stroke-linejoin="round"/></svg>';
    cursor.style.cssText =
      "position:fixed;left:720px;top:360px;z-index:2147483647;pointer-events:none;transform:translate(-3px,-2px);transition:opacity 120ms ease;";
    document.documentElement.appendChild(cursor);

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
        ring.style.cssText = `position:fixed;left:${e.clientX}px;top:${e.clientY}px;width:14px;height:14px;border-radius:999px;border:2px solid rgba(126,167,255,0.95);transform:translate(-50%,-50%) scale(0.7);opacity:0.95;pointer-events:none;z-index:2147483646;transition:transform 320ms cubic-bezier(0.22,1,0.36,1),opacity 320ms ease;`;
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

/** Smooth pointer controller with cubic ease-in-out glides (560-850ms). */
function createPointer(page, startX = 720, startY = 360) {
  let curX = startX;
  let curY = startY;

  const easeInOutCubic = (t) =>
    t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

  async function jump(x, y) {
    curX = x;
    curY = y;
    await page.mouse.move(x, y, { steps: 1 });
  }

  async function glideToPoint(targetX, targetY, durationMs = 720) {
    const startTime = Date.now();
    const fromX = curX;
    const fromY = curY;
    const frames = Math.max(18, Math.round(durationMs / 22));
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
    { durationMs = 720, pauseMs = 200, offsetX = 0, offsetY = 0 } = {}
  ) {
    await locator.waitFor({ state: "visible", timeout: 12000 });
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
    if ((opts.afterMs ?? 400) > 0) await sleep(opts.afterMs ?? 400);
    return box;
  }

  async function typeText(text, { charDelayMs = 36 } = {}) {
    for (const ch of text) {
      await page.keyboard.type(ch, { delay: 0 });
      await sleep(charDelayMs);
    }
  }

  return { jump, glideToPoint, moveTo, click, typeText };
}

async function seedProjectMedia(request) {
  const uploads = [
    // Rich SCRAPHEART stills, video takes, and audio score scoped to proj-scrapheart
    {
      file: "marketing/public/trailer-shot-6.png",
      name: "scrapheart_wreck_dusk.png",
      mimeType: "image/png",
      projectId: "proj-scrapheart"
    },
    {
      file: "marketing/public/trailer-shot-5.png",
      name: "scrapheart_rider_unmasked.png",
      mimeType: "image/png",
      projectId: "proj-scrapheart"
    },
    {
      file: "marketing/public/trailer-shot-3.png",
      name: "scrapheart_desert_drift.png",
      mimeType: "image/png",
      projectId: "proj-scrapheart"
    },
    {
      file: "marketing/public/trailer-shot-2.png",
      name: "scrapheart_chain_buggy.png",
      mimeType: "image/png",
      projectId: "proj-scrapheart"
    },
    {
      file: "marketing/public/trailer-shot-1.png",
      name: "scrapheart_convoy_horizon.png",
      mimeType: "image/png",
      projectId: "proj-scrapheart"
    },
    {
      file: "demo/public/casts/promo/take-drift.webm",
      name: "scrapheart_drift_take.webm",
      mimeType: "video/webm",
      projectId: "proj-scrapheart"
    },
    {
      file: "demo/public/casts/promo/take-rider.webm",
      name: "scrapheart_rider_take.webm",
      mimeType: "video/webm",
      projectId: "proj-scrapheart"
    },
    {
      file: "demo/public/casts/promo/trailer-music.mp3",
      name: "scrapheart_trailer_score.mp3",
      mimeType: "audio/mpeg",
      projectId: "proj-scrapheart"
    },
    // Deep-sea stills for The Silent Abyss so All Projects shows distinct workspace media
    {
      file: "marketing/public/deep-shot-1.jpg",
      name: "abyss_vessel_dusk.jpg",
      mimeType: "image/jpeg",
      projectId: "proj-abyss"
    },
    {
      file: "marketing/public/deep-shot-3.jpg",
      name: "abyss_bioluminescent_bloom.jpg",
      mimeType: "image/jpeg",
      projectId: "proj-abyss"
    }
  ];

  // Check if already seeded in this running server instance.
  const existingRes = await request.get(
    `${WEB_URL}/trpc/assets.list?input=${encodeURIComponent(
      JSON.stringify({ project_id: "proj-scrapheart", page_size: 20 })
    )}`
  );
  if (existingRes.ok()) {
    const body = await existingRes.json();
    const assets = body?.result?.data?.assets ?? [];
    if (assets.some((a) => a.name === "scrapheart_trailer_score.mp3")) {
      console.log("[seed] proj-scrapheart media already seeded, skipping");
      return;
    }
  }

  for (const item of uploads) {
    const absPath = path.join(REPO_ROOT, item.file);
    if (!fs.existsSync(absPath)) {
      console.warn(`[seed] missing file ${item.file}, skipping`);
      continue;
    }
    const res = await request.post(`${WEB_URL}/api/assets`, {
      multipart: {
        json: JSON.stringify({
          name: item.name,
          content_type: item.mimeType,
          project_id: item.projectId
        }),
        file: {
          name: item.name,
          mimeType: item.mimeType,
          buffer: fs.readFileSync(absPath)
        }
      }
    });
    if (!res.ok()) {
      console.warn(
        `[seed] upload failed for ${item.name}: ${res.status()} ${await res.text()}`
      );
    } else {
      console.log(`[seed] uploaded ${item.name} -> ${item.projectId}`);
    }
  }
}

async function dismissTransientPrompts(page) {
  const noThanks = page.getByRole("button", { name: /^no thanks$/i });
  if (await noThanks.isVisible().catch(() => false)) {
    await noThanks.click().catch(() => {});
    await sleep(300);
  }
}

async function measureRect(locator) {
  try {
    const box = await locator.boundingBox();
    if (!box || box.width <= 0 || box.height <= 0) return null;
    return {
      x: Math.round(box.x),
      y: Math.round(box.y),
      width: Math.round(box.width),
      height: Math.round(box.height)
    };
  } catch {
    return null;
  }
}

function transcodeTrimmed(rawWebm, outMp4, startSec, endSec) {
  const duration = Math.max(2, endSec - startSec);
  execFileSync(
    "ffmpeg",
    [
      "-y",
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
    ],
    { stdio: "pipe" }
  );
  const probe = execFileSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      outMp4
    ],
    { encoding: "utf8" }
  ).trim();
  return Number.parseFloat(probe) || duration;
}

/** Fast pre-recording setup helper to switch into SCRAPHEART — Trailer. */
async function selectScrapheartInstant(page) {
  const trigger = page
    .locator("button.selector-menu-button, button.selector-button")
    .first();
  await trigger.waitFor({ state: "visible", timeout: 12000 });
  await trigger.click();
  await sleep(350);
  const scrapheart = page
    .locator(".project-menu-item", { hasText: /SCRAPHEART/i })
    .or(page.getByText(/SCRAPHEART — Trailer/i))
    .first();
  await scrapheart.waitFor({ state: "visible", timeout: 10000 });
  await scrapheart.click();
  await sleep(900);
}

async function recordBeat(browser, beatId, runFn) {
  console.log(`\n=== Recording ${beatId} ===`);
  const beatRawDir = path.join(RAW_DIR, beatId);
  fs.rmSync(beatRawDir, { recursive: true, force: true });
  fs.mkdirSync(beatRawDir, { recursive: true });

  const context = await browser.newContext({
    viewport: VIEWPORT,
    colorScheme: "dark",
    recordVideo: { dir: beatRawDir, size: VIEWPORT }
  });
  await context.addInitScript(installCursorScript);

  const page = await context.newPage();
  const pointer = createPointer(page, 720, 360);
  const video = page.video();
  const recordOriginMs = Date.now();
  const nowSec = () => (Date.now() - recordOriginMs) / 1000;

  let trimStartSec = 0;
  const rawMarks = {};
  const highlights = {};

  const markStart = () => {
    trimStartSec = nowSec();
    rawMarks.start = 0;
    console.log(`  [${beatId}] trimStart @ ${trimStartSec.toFixed(2)}s`);
  };
  const mark = (name) => {
    const rel = Math.max(0, nowSec() - trimStartSec);
    rawMarks[name] = Number(rel.toFixed(2));
    console.log(`  [${beatId}] mark ${name} = ${rel.toFixed(2)}s`);
  };
  const setHighlight = (key, rect) => {
    if (rect) highlights[key] = rect;
  };

  await page.goto(`${WEB_URL}/`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1800);
  await dismissTransientPrompts(page);
  await pointer.jump(720, 360);

  await runFn({ page, pointer, markStart, mark, setHighlight });
  const trimEndSec = nowSec();

  await page.close();
  const rawVideoPath = await video.path();
  await context.close();

  const outMp4 = path.join(CAST_DIR, `${beatId}.mp4`);
  const durationSeconds = Number(
    transcodeTrimmed(rawVideoPath, outMp4, trimStartSec, trimEndSec).toFixed(2)
  );
  console.log(
    `  [${beatId}] wrote ${outMp4} (${durationSeconds}s, marks=${JSON.stringify(rawMarks)})`
  );

  return { durationSeconds, marks: rawMarks, highlights };
}

async function main() {
  const existingMetrics = fs.existsSync(METRICS_PATH)
    ? JSON.parse(fs.readFileSync(METRICS_PATH, "utf8"))
    : { capturedAt: null, viewport: VIEWPORT, beats: {} };

  // Keep only the current 4 Day-1 new-user beats in metrics when running a full capture.
  if (!ONLY) {
    existingMetrics.beats = {};
  }

  const browser = await chromium.launch({
    headless: true,
    args: ["--autoplay-policy=no-user-gesture-required"]
  });

  try {
    // Seed SCRAPHEART & Abyss media into the disposable backend once before recording.
    const seedCtx = await browser.newContext();
    await seedProjectMedia(seedCtx.request);
    await seedCtx.close();

    // ── Flow 01: Connect your models & tools (~17.5s, calm & linear) ────────
    if (!ONLY || ONLY.has("beat-01-setup")) {
      existingMetrics.beats["beat-01-setup"] = await recordBeat(
        browser,
        "beat-01-setup",
        async ({ page, pointer, markStart, mark, setHighlight }) => {
          await selectScrapheartInstant(page);
          await pointer.jump(640, 320);
          await sleep(450);

          markStart();
          mark("providers");

          // Calm 0.9s Home beat showing the clean 5-icon rail before clicking Settings.
          await sleep(900);
          const settingsBtn = page
            .locator(".right-actions")
            .getByRole("button", { name: /Settings/i })
            .or(page.getByRole("button", { name: /Settings/i }))
            .first();
          await pointer.click(settingsBtn, {
            durationMs: 780,
            pauseMs: 140,
            afterMs: 420
          });

          // Measure the unified 240px Settings rail (now with embedded Search + ?).
          const settingsRail = page
            .locator(".settings-rail, nav.settings-sidebar")
            .first();
          setHighlight("settingsRail", await measureRect(settingsRail));
          mark("settingsOpen");

          // Hold 2.6s on Models & providers (single Manage button, Sign in with ChatGPT, collapsed Advanced).
          await sleep(2600);

          // Step 2: Agents & tools -> MCP integration (unified coding-agents card).
          mark("mcpAgents");
          const agentsLink = page
            .getByRole("button", { name: /Agents & tools/i })
            .first();
          if (await agentsLink.isVisible().catch(() => false)) {
            await pointer.click(agentsLink, {
              durationMs: 680,
              pauseMs: 140,
              afterMs: 550
            });
            const mcpAnchor = page
              .getByRole("button", { name: /^MCP integration$/i })
              .first();
            if (await mcpAnchor.isVisible().catch(() => false)) {
              await pointer.click(mcpAnchor, {
                durationMs: 560,
                pauseMs: 120,
                afterMs: 2650
              });
            } else {
              await sleep(2500);
            }
          }

          // Step 3: Connections & services -> calm 1-line Library search + collapsed Extension connected card.
          mark("connections");
          const connectionsLink = page
            .getByRole("button", { name: /Connections & services/i })
            .first();
          if (await connectionsLink.isVisible().catch(() => false)) {
            await pointer.click(connectionsLink, {
              durationMs: 680,
              pauseMs: 140,
              afterMs: 600
            });
            const librarySearchAnchor = page
              .getByRole("button", { name: /^Library search$/i })
              .first();
            if (await librarySearchAnchor.isVisible().catch(() => false)) {
              await pointer.click(librarySearchAnchor, {
                durationMs: 560,
                pauseMs: 120,
                afterMs: 2700
              });
            } else {
              await sleep(2600);
            }
          }
        }
      );
    }

    // ── Flow 02: Create right from Home (~19.0s, calm & linear) ─────────────
    if (!ONLY || ONLY.has("beat-02-create")) {
      existingMetrics.beats["beat-02-create"] = await recordBeat(
        browser,
        "beat-02-create",
        async ({ page, pointer, markStart, mark, setHighlight }) => {
          await selectScrapheartInstant(page);
          await page
            .locator('[data-testid="create-grid-item"]')
            .first()
            .waitFor({ state: "visible", timeout: 15000 })
            .catch(() => {});

          // Click into the compact pill briefly before trimStart to pre-bind
          // Video & Audio models, then blur back to the calm single-line idle pill!
          const promptTextarea = page.locator("textarea").first();
          if (await promptTextarea.isVisible().catch(() => false)) {
            await promptTextarea.click().catch(() => {});
            await sleep(280);
          }
          for (const modeName of ["Video", "Audio"]) {
            const btn = page
              .getByRole("button", { name: new RegExp(`^${modeName}$`, "i") })
              .last();
            if (await btn.isVisible().catch(() => false)) {
              await btn.click().catch(() => {});
              await sleep(220);
              const pickBtn = page
                .getByRole("button", {
                  name: /Select (a |video |audio )?model/i
                })
                .first();
              if (await pickBtn.isVisible().catch(() => false)) {
                await pickBtn.click().catch(() => {});
                await sleep(260);
                const firstOption = page
                  .locator('[role="option"], [role="menuitem"]')
                  .first();
                if (await firstOption.isVisible().catch(() => false)) {
                  await firstOption.click().catch(() => {});
                  await sleep(220);
                } else {
                  await page.keyboard.press("Escape").catch(() => {});
                }
              }
            }
          }
          const resetImageBtn = page
            .getByRole("button", { name: /^Image$/i })
            .last();
          if (await resetImageBtn.isVisible().catch(() => false)) {
            await resetImageBtn.click().catch(() => {});
            await sleep(240);
          }

          // Click empty canvas space so the floating composer collapses cleanly to its idle pill.
          await page.mouse.click(1260, 480);
          await sleep(500);
          await pointer.jump(760, 340);
          await sleep(300);

          markStart();
          mark("promptFlow");

          // Hold 1.8s so viewer sees the eyebrow-free gallery and calm compact idle pill.
          await sleep(1800);

          // Click into the compact pill -> watch it smoothly expand -> type prompt!
          await pointer.click(promptTextarea, {
            durationMs: 760,
            pauseMs: 160,
            afterMs: 360
          });

          // Measure expanded composer geometry right after smooth expansion.
          const composerBox = await measureRect(
            page.locator(".create-prompt-bar").first()
          );
          setHighlight("composer", composerBox);
          mark("composerFocus");

          await pointer.typeText(
            "Wasteland rider crossing salt flats at dusk, 35mm film",
            { charDelayMs: 36 }
          );
          await sleep(1250);

          // Step calmly across Video -> Audio -> Image.
          mark("switchMedium");
          const videoBtn = page
            .getByRole("button", { name: /^Video$/i })
            .last();
          const audioBtn = page
            .getByRole("button", { name: /^Audio$/i })
            .last();
          const imageBtn = page
            .getByRole("button", { name: /^Image$/i })
            .last();

          if (await videoBtn.isVisible().catch(() => false)) {
            await pointer.click(videoBtn, {
              durationMs: 620,
              pauseMs: 140,
              afterMs: 1700
            });
          }
          if (await audioBtn.isVisible().catch(() => false)) {
            await pointer.click(audioBtn, {
              durationMs: 560,
              pauseMs: 140,
              afterMs: 1700
            });
          }
          if (await imageBtn.isVisible().catch(() => false)) {
            await pointer.click(imageBtn, {
              durationMs: 560,
              pauseMs: 120,
              afterMs: 850
            });
          }

          // Glide up to the grid and preview audio waveform, then hover-play video take.
          mark("reviewMedia");
          mark("reviewAudio");
          const audioTile = page
            .locator('[data-testid="create-grid-item"]')
            .filter({ has: page.locator("audio, canvas") })
            .first();
          const fallbackAudioTile = page
            .locator('[data-testid="create-grid-item"]')
            .filter({ hasText: /score|mp3|audio|0:/i })
            .first();
          const targetAudio = (await audioTile.count())
            ? audioTile
            : fallbackAudioTile;
          if (await targetAudio.isVisible().catch(() => false)) {
            const audioRect = await measureRect(targetAudio);
            setHighlight("audioTile", audioRect);
            await pointer.click(targetAudio, {
              durationMs: 760,
              pauseMs: 140,
              afterMs: 2450
            });
          } else {
            await sleep(2400);
          }

          mark("reviewVideo");
          const namedVideoTile = page
            .locator('[data-testid="create-grid-item"]')
            .filter({
              has: page.locator(
                '[aria-label*="rider_take"], [aria-label*="drift_take"], [aria-label*=".webm"]'
              )
            })
            .first();
          const fallbackVideoTile = page
            .locator('[data-testid="create-grid-item"]')
            .nth(1);
          const videoTile = (await namedVideoTile.count())
            ? namedVideoTile
            : fallbackVideoTile;
          if (await videoTile.isVisible().catch(() => false)) {
            const videoRect = await measureRect(videoTile);
            setHighlight("videoTile", videoRect);
            await pointer.moveTo(videoTile, {
              durationMs: 680,
              pauseMs: 2450
            });
          } else {
            await sleep(2400);
          }
        }
      );
    }

    // ── Flow 03: Direct a consistent character (~18.0s, calm & linear) ──────
    if (!ONLY || ONLY.has("beat-03-reference")) {
      existingMetrics.beats["beat-03-reference"] = await recordBeat(
        browser,
        "beat-03-reference",
        async ({ page, pointer, markStart, mark, setHighlight }) => {
          await pointer.jump(460, 320);
          await sleep(450);

          markStart();
          mark("openMarta");

          await sleep(600);
          const refsBtn = page
            .getByRole("button", { name: /^References$/i })
            .first();
          await pointer.click(refsBtn, {
            durationMs: 720,
            pauseMs: 160,
            afterMs: 2000
          });

          // Open character reference Marta in her simplified dedicated studio tab.
          const martaCard = page
            .getByRole("button", { name: /Marta/i })
            .or(page.getByText(/^Marta$/))
            .first();
          await pointer.click(martaCard, {
            durationMs: 740,
            pauseMs: 160,
            afterMs: 450
          });

          const heroRect = await page
            .evaluate(() => {
              const imgs = [...document.querySelectorAll("img")]
                .map((img) => ({ img, r: img.getBoundingClientRect() }))
                .filter(({ r }) => r.width >= 220 && r.height >= 160)
                .sort(
                  (a, b) => b.r.width * b.r.height - a.r.width * a.r.height
                );
              if (!imgs.length) return null;
              const { r } = imgs[0];
              return {
                x: Math.round(r.x),
                y: Math.round(r.y),
                width: Math.round(r.width),
                height: Math.round(r.height)
              };
            })
            .catch(() => null);
          setHighlight("martaHero", heroRect);
          mark("martaOpen");
          await sleep(2500);

          // Glide calmly to the docked Reference assistant, hover starters, then type a prompt.
          mark("assistant");
          const assistantHeading = page
            .getByText(/Reference assistant/i)
            .first();
          if (await assistantHeading.isVisible().catch(() => false)) {
            const panelRect = await assistantHeading
              .evaluate((el) => {
                let cur = el.parentElement;
                while (
                  cur &&
                  cur.getBoundingClientRect().height < 720 &&
                  cur.parentElement
                ) {
                  cur = cur.parentElement;
                }
                const r = (cur ?? el).getBoundingClientRect();
                return {
                  x: Math.round(r.x),
                  y: Math.round(r.y),
                  width: Math.round(r.width),
                  height: Math.round(r.height)
                };
              })
              .catch(() => null);
            setHighlight("assistantPanel", panelRect);
          }

          const starter1 = page
            .getByRole("button", { name: /Refine prompt description/i })
            .first();
          const starter2 = page
            .getByRole("button", { name: /Extract & apply palette/i })
            .first();

          if (await starter1.isVisible().catch(() => false)) {
            await pointer.moveTo(starter1, { durationMs: 780, pauseMs: 1050 });
          }
          if (await starter2.isVisible().catch(() => false)) {
            await pointer.moveTo(starter2, { durationMs: 560, pauseMs: 1200 });
          }

          // Focus assistant composer and type a concrete brief (never submit -> zero error toasts).
          const assistantInput = page
            .locator(
              'textarea[placeholder*="refine"], textarea[placeholder*="Ask to refine"], textarea[placeholder*="Ask about"], [contenteditable="true"]'
            )
            .last();
          if (await assistantInput.isVisible().catch(() => false)) {
            await pointer.click(assistantInput, {
              durationMs: 680,
              pauseMs: 140,
              afterMs: 160
            });
            await pointer.typeText(
              "Extract Marta's warm tungsten and slate color palette from this still",
              { charDelayMs: 34 }
            );
            await sleep(2500);
          } else {
            await sleep(2500);
          }
        }
      );
    }

    // ── Flow 04: Find work & start what's next (~19.5s, calm & linear) ──────
    if (!ONLY || ONLY.has("beat-04-organize")) {
      existingMetrics.beats["beat-04-organize"] = await recordBeat(
        browser,
        "beat-04-organize",
        async ({ page, pointer, markStart, mark, setHighlight }) => {
          await selectScrapheartInstant(page);
          await pointer.jump(460, 320);
          await sleep(450);

          markStart();
          mark("documents");

          await sleep(550);
          const docsBtn = page
            .getByRole("button", { name: /^Documents$/i })
            .first();
          await pointer.click(docsBtn, {
            durationMs: 700,
            pauseMs: 160,
            afterMs: 2200
          });

          // Measure single-row Documents filter bar (Search + chips + Last updated + Grid/List).
          const searchDocs = page
            .getByRole("textbox", { name: /Search documents/i })
            .or(page.locator('input[placeholder*="Search documents"]'))
            .first();
          const listViewBtn = page
            .getByRole("button", { name: /^List view$/i })
            .first();
          const gridViewBtn = page
            .getByRole("button", { name: /^Grid view$/i })
            .first();
          const sBox = await measureRect(searchDocs);
          const lBox = await measureRect(listViewBtn);
          if (sBox && lBox) {
            setHighlight("docToolbar", {
              x: sBox.x,
              y: Math.min(sBox.y, lBox.y),
              width: lBox.x + lBox.width - sBox.x,
              height: Math.max(sBox.height, lBox.height)
            });
          }
          mark("docToolbar");

          // Toggle List view -> Grid view, then filter Storyboards -> All.
          if (await listViewBtn.isVisible().catch(() => false)) {
            await pointer.click(listViewBtn, {
              durationMs: 680,
              pauseMs: 140,
              afterMs: 1800
            });
          }
          if (await gridViewBtn.isVisible().catch(() => false)) {
            await pointer.click(gridViewBtn, {
              durationMs: 480,
              pauseMs: 120,
              afterMs: 1000
            });
          }
          const storyboardsChip = page
            .getByRole("button", { name: /Storyboards/i })
            .first();
          const allChip = page.getByRole("button", { name: /^All\b/i }).first();
          if (await storyboardsChip.isVisible().catch(() => false)) {
            await pointer.click(storyboardsChip, {
              durationMs: 640,
              pauseMs: 140,
              afterMs: 1800
            });
          }
          if (await allChip.isVisible().catch(() => false)) {
            await pointer.click(allChip, {
              durationMs: 560,
              pauseMs: 120,
              afterMs: 900
            });
          }

          // Open the crisp 2-row Library drawer beside Documents -> toggle All projects.
          mark("library");
          const libraryBtn = page
            .getByRole("button", { name: /^Library$/i })
            .first();
          await pointer.click(libraryBtn, {
            durationMs: 720,
            pauseMs: 140,
            afterMs: 1500
          });

          const thisProjectToggle = page
            .getByRole("button", { name: /^This project$/i })
            .first();
          const allProjectsToggle = page
            .getByRole("button", { name: /^All projects$/i })
            .first();
          if (await allProjectsToggle.isVisible().catch(() => false)) {
            const thisBox = await measureRect(thisProjectToggle);
            const allPBox = await measureRect(allProjectsToggle);
            if (thisBox && allPBox) {
              setHighlight("libraryScope", {
                x: Math.min(thisBox.x, allPBox.x),
                y: Math.min(thisBox.y, allPBox.y),
                width:
                  Math.max(
                    thisBox.x + thisBox.width,
                    allPBox.x + allPBox.width
                  ) - Math.min(thisBox.x, allPBox.x),
                height: Math.max(thisBox.height, allPBox.height)
              });
            }
            mark("libraryScope");
            await pointer.click(allProjectsToggle, {
              durationMs: 620,
              pauseMs: 140,
              afterMs: 2200
            });
          } else {
            await sleep(2000);
          }

          // Click the outlined "+ New" button in the top bar -> hold 2.8s on friendly menu.
          mark("newMenu");
          const plusBtn = page
            .locator(".new-tab-icon")
            .or(page.getByRole("button", { name: /^\+? ?New$|open or create/i }))
            .first();
          await pointer.click(plusBtn, {
            durationMs: 740,
            pauseMs: 160,
            afterMs: 320
          });
          const menuBox = await measureRect(
            page.locator('[role="menu"], .MuiPopover-paper').last()
          );
          setHighlight("newMenu", menuBox);
          mark("newMenuOpen");
          await sleep(2800);
        }
      );
    }

    existingMetrics.capturedAt = new Date().toISOString();
    fs.writeFileSync(
      METRICS_PATH,
      `${JSON.stringify(existingMetrics, null, 2)}\n`
    );
    console.log(`\nSaved metrics to ${METRICS_PATH}`);
  } finally {
    await browser.close();
  }
}

await main();
