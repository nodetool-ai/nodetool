/**
 * Phase 4 Creative Canvas browser parity suite.
 *
 * Exercises the eight end-to-end canvas interaction contracts in a real browser
 * against the live backend + Vite app before and after replacing React Flow
 * with `@nodetool-ai/canvas-stage`:
 *
 *   1. Drag-to-shot highlight, "consumed" drop commit, and image snap-back.
 *   2. Storyboard shot reorder within and across lanes plus unchanged-slot snap-back.
 *   3. Nested wheel scrolling inside LinkedNodeView and Note textareas,
 *      clicking a LinkedNodeView video card to select without dragging, and
 *      portaled SceneClipDialog event isolation.
 *   4. Inline text and note editing with autoHeight growth and shrinking
 *      (deleting text and widening the card, no dropped keystrokes or focus
 *      loss) plus live arrow and tag repositioning.
 *   5. Pen stroke on a TakeNode (`canvasToScreen` + `pointerType`) and
 *      attached ink stroke (stroke-only hit-testing at zoom 2, empty interior
 *      non-hit, and clickable inline ink words).
 *   6. Raised edges above frames and items, clicking edge hit path to select
 *      without empty-canvas click/drag, clicking empty canvas to clear edge
 *      selection, double-click label editing, and Delete removal.
 *   7. Screen-to-capture pixel alignment (`canvasCapture.ts` vs rendered DOM
 *      and `CanvasTagLayer`) across zoom levels 0.5, 1, and 2.
 *   8. Single undo step per gesture, Delete after Cmd/Ctrl+A, paste, and
 *      SelectionBar button click, and zero duplicate Cmd/Ctrl+Z, Delete, or
 *      Escape firing.
 */

import { readFile } from "node:fs/promises";
import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { test, expect } from "./fixtures";

const CANVAS_MIME = "application/vnd.nodetool.canvas+json";
const WAVE_IMG_URL = new URL(
  "../../public/examples/canvas/midnight-laundry/01-wave.jpg",
  import.meta.url
);
const DOOR_IMG_URL = new URL(
  "../../public/examples/canvas/midnight-laundry/03-door.jpg",
  import.meta.url
);
const PRESENTER_MP4_URL = new URL(
  "../../../packages/base-nodes/nodetool/assets/nodetool-base/recipe-inputs/presenter.mp4",
  import.meta.url
);

const BASELINE_SCREENSHOT_PATH = process.env.CREATIVE_CANVAS_BASELINE_SCREENSHOT;

/* ---------------------------------------------------------------- helpers */

interface UploadedAsset {
  id: string;
  name: string;
  content_type?: string;
}

async function uploadAsset(
  request: APIRequestContext,
  file: { name: string; mimeType: string; buffer: Buffer }
): Promise<UploadedAsset> {
  const res = await request.post("/api/assets", {
    multipart: { file }
  });
  expect(res.ok(), `upload ${file.name}: ${await res.text()}`).toBe(true);
  return (await res.json()) as UploadedAsset;
}

async function createStoryboard(
  request: APIRequestContext,
  name: string,
  document: Record<string, unknown>
): Promise<string> {
  const res = await request.post("/trpc/storyboards.create", {
    data: { name, document }
  });
  expect(res.ok(), `create storyboard ${name}: ${await res.text()}`).toBe(true);
  const body = (await res.json()) as { result: { data: { id: string } } };
  return body.result.data.id;
}

interface StoryboardShotRecord {
  id: string;
  index: number;
  scene_id?: string | null;
  keyframe?: { asset_id?: string; uri?: string } | null;
  take_notes?: Array<{
    id: string;
    take_asset_id: string;
    seconds: number;
    text?: string;
    marks?: Array<{ kind: string; points?: [number, number][] }>;
  }>;
}

async function fetchStoryboardDocument(
  request: APIRequestContext,
  boardId: string
): Promise<{ shots: StoryboardShotRecord[] }> {
  const res = await request.get(
    `/trpc/storyboards.get?input=${encodeURIComponent(JSON.stringify({ id: boardId }))}`
  );
  expect(res.ok(), `get storyboard ${boardId}: ${await res.text()}`).toBe(true);
  const body = (await res.json()) as {
    result: { data: { document: { shots: StoryboardShotRecord[] } } };
  };
  return body.result.data.document;
}

async function createCanvas(
  request: APIRequestContext,
  doc: {
    title: string;
    items: Record<string, unknown>[];
    relationships?: Record<string, unknown>[];
    tags?: Record<string, number>;
    nextTag?: number;
    viewport?: { x: number; y: number; zoom: number };
  }
): Promise<string> {
  const fullDoc = {
    id: "pending",
    title: doc.title,
    revision: 1,
    items: doc.items,
    relationships: doc.relationships ?? [],
    requests: [],
    tags: doc.tags ?? {},
    nextTag: doc.nextTag ?? Math.max(1, ...Object.values(doc.tags ?? {}), 0) + 1,
    viewport: doc.viewport ?? { x: 0, y: 0, zoom: 1 }
  };
  const asset = await uploadAsset(request, {
    name: `${doc.title}.canvas.json`,
    mimeType: CANVAS_MIME,
    buffer: Buffer.from(JSON.stringify(fullDoc), "utf8")
  });
  return asset.id;
}

async function openCanvas(page: Page, canvasId: string): Promise<void> {
  await page.goto(`/canvas/${canvasId}`);
  await expect(page.locator('[data-workflow-editor="true"]')).toBeVisible();
}

/** Renderer-agnostic item tile selector (React Flow + future CanvasStage). */
function itemTile(page: Page, id: string): Locator {
  return page.locator(`[data-stage-item-id="${id}"], .react-flow__node[data-id="${id}"]`);
}

function edgeGroup(page: Page, id: string): Locator {
  return page.locator(`[data-edge-id="${id}"], .react-flow__edge[data-id="${id}"]`);
}

function edgeHitPath(page: Page, id: string): Locator {
  return page.locator(
    `[data-edge-id="${id}"] [data-stage-interactive], .react-flow__edge[data-id="${id}"] .react-flow__edge-interaction`
  );
}

async function expectItemSelected(tile: Locator, selected = true): Promise<void> {
  await expect
    .poll(async () =>
      tile.evaluate((el) => {
        return (
          el.classList.contains("selected") ||
          el.getAttribute("aria-selected") === "true" ||
          el.getAttribute("data-selected") === "true"
        );
      })
    )
    .toBe(selected);
}

async function expectEdgeSelected(edge: Locator, selected = true): Promise<void> {
  await expect
    .poll(async () =>
      edge.evaluate((el) => {
        return (
          el.classList.contains("selected") ||
          el.getAttribute("aria-selected") === "true" ||
          el.getAttribute("data-selected") === "true"
        );
      })
    )
    .toBe(selected);
}

async function requireBox(locator: Locator, label: string): Promise<{
  x: number;
  y: number;
  width: number;
  height: number;
}> {
  const box = await locator.boundingBox();
  if (!box) {
    throw new Error(`Expected bounding box for ${label}`);
  }
  return box;
}

async function readViewportTransform(page: Page): Promise<string> {
  return page
    .locator(".react-flow__viewport, .nt-stage-layer")
    .first()
    .evaluate((el) => getComputedStyle(el).transform);
}

function baseStoryboardDoc(shots: Record<string, unknown>[], extra: Record<string, unknown> = {}) {
  return {
    screenplay: null,
    brief: "Creative canvas parity fixture",
    style: "clean cinema",
    aspectRatio: "16:9",
    directorModel: null,
    imageModel: null,
    videoModel: null,
    setupStage: "done",
    shots,
    ...extra
  };
}

/* --------------------------------------------------------------- Flow 1 */

test.describe("Creative Canvas parity suite", () => {
  // Warm Vite's lazy CreativeCanvasPage route and dependency optimizer once
  // before Test 1 attaches the strict pageErrors fixture.
  test.beforeAll(async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.addInitScript(() => {
      window.localStorage.setItem(
        "onboarding",
        JSON.stringify({
          state: {
            completed: {
              welcome: true,
              providers: true,
              chat: true,
              image: true,
              nodes: true,
              connect: true,
              run: true
            },
            dismissed: true
          },
          version: 2
        })
      );
      window.localStorage.setItem("mode", "dark");
    });
    await page.goto("/canvas/new");
    await page.locator('[data-workflow-editor="true"]').waitFor({ state: "visible", timeout: 30_000 });
    await context.close();
  });

  test("1. drag-to-shot highlight, consumed drop commit, and image snap-back", async ({
    page,
    request
  }) => {
    const [waveBuf, doorBuf] = await Promise.all([
      readFile(WAVE_IMG_URL),
      readFile(DOOR_IMG_URL)
    ]);
    const wave = await uploadAsset(request, {
      name: "wave.jpg",
      mimeType: "image/jpeg",
      buffer: waveBuf
    });
    const door = await uploadAsset(request, {
      name: "door.jpg",
      mimeType: "image/jpeg",
      buffer: doorBuf
    });

    const boardId = await createStoryboard(
      request,
      "Drag To Shot Board",
      baseStoryboardDoc([
        {
          type: "shot",
          id: "shot-1",
          index: 0,
          slug: "Opening wave",
          action: "Waves hit the glass",
          status: "keyframe_ready",
          keyframe: { type: "image", asset_id: wave.id, uri: `asset://${wave.id}` },
          keyframe_versions: [{ type: "image", asset_id: wave.id, uri: `asset://${wave.id}` }]
        },
        {
          type: "shot",
          id: "shot-2",
          index: 1,
          slug: "The door",
          action: "The door swings open",
          status: "planned"
        }
      ])
    );

    const canvasId = await createCanvas(request, {
      title: "Parity Flow 1",
      items: [
        {
          id: "img-candidate",
          type: "image",
          x: 80,
          y: 120,
          width: 220,
          height: 140,
          mediaKey: "",
          assetId: door.id,
          caption: "Door candidate",
          createdBy: "user"
        },
        {
          id: "strip-1",
          type: "storyboard-strip",
          storyboardId: boardId,
          x: 420,
          y: 100,
          width: 560,
          height: 280,
          createdBy: "user"
        }
      ],
      viewport: { x: 40, y: 40, zoom: 1 }
    });

    await openCanvas(page, canvasId);

    const imgTile = itemTile(page, "img-candidate");
    const shot2 = page.getByTestId("storyboard-shot-node-shot-2");
    await expect(imgTile).toBeVisible();
    await expect(shot2).toBeVisible();

    const beforeImg = await requireBox(imgTile, "img-candidate");
    const shot2Box = await requireBox(shot2, "shot-2");

    // Drag the image over shot-2 and verify live drop-target highlight + dimming.
    await page.mouse.move(
      beforeImg.x + beforeImg.width / 2,
      beforeImg.y + beforeImg.height / 2
    );
    await page.mouse.down();
    await page.mouse.move(
      shot2Box.x + shot2Box.width / 2,
      shot2Box.y + shot2Box.height / 2,
      { steps: 14 }
    );

    await expect(shot2).toHaveAttribute("data-drop-target", "true");
    await expect(shot2.getByText("Place still")).toBeVisible();
    const dragOpacity = await imgTile.evaluate((el) => Number(getComputedStyle(el).opacity));
    expect(dragOpacity).toBeLessThan(0.7);

    // Release over shot-2: commit is consumed and the image snaps back to its origin.
    await page.mouse.up();
    await expect(shot2).not.toHaveAttribute("data-drop-target");

    await expect
      .poll(async () => {
        const after = await requireBox(imgTile, "img-candidate after snap-back");
        return Math.hypot(after.x - beforeImg.x, after.y - beforeImg.y);
      })
      .toBeLessThan(3);

    await expect(imgTile.getByText("In shot 2")).toBeVisible();

    await expect
      .poll(async () => {
        const doc = await fetchStoryboardDocument(request, boardId);
        return doc.shots.find((s) => s.id === "shot-2")?.keyframe?.asset_id ?? null;
      })
      .toBe(door.id);
  });

  /* --------------------------------------------------------------- Flow 2 */

  test("2. storyboard shot reorder within and across lanes plus unchanged-slot snap-back", async ({
    page,
    request
  }) => {
    const boardId = await createStoryboard(
      request,
      "Shot Reorder Board",
      baseStoryboardDoc(
        [
          { type: "shot", id: "shot-a", index: 0, scene_id: "scene-1", slug: "Alpha", action: "Alpha", status: "planned" },
          { type: "shot", id: "shot-b", index: 1, scene_id: "scene-1", slug: "Beta", action: "Beta", status: "planned" },
          { type: "shot", id: "shot-c", index: 2, scene_id: "scene-2", slug: "Gamma", action: "Gamma", status: "planned" }
        ],
        {
          screenplay: {
            type: "screenplay",
            id: "sp-reorder",
            title: "Shot Reorder Board",
            scenes: [
              { type: "scene", id: "scene-1", slugline: "INT. LAUNDROMAT" },
              { type: "scene", id: "scene-2", slugline: "EXT. ALLEY" }
            ],
            shots: []
          }
        }
      )
    );

    const canvasId = await createCanvas(request, {
      title: "Parity Flow 2",
      items: [
        {
          id: "strip-reorder",
          type: "storyboard-strip",
          storyboardId: boardId,
          x: 120,
          y: 60,
          width: 600,
          height: 500,
          createdBy: "user"
        }
      ],
      viewport: { x: 40, y: 20, zoom: 1 }
    });

    await openCanvas(page, canvasId);

    const shotA = page.getByTestId("storyboard-shot-node-shot-a");
    const shotB = page.getByTestId("storyboard-shot-node-shot-b");
    const shotC = page.getByTestId("storyboard-shot-node-shot-c");
    await expect(shotA).toBeVisible();
    await expect(shotB).toBeVisible();
    await expect(shotC).toBeVisible();

    const initA = await requireBox(shotA, "shot-a initial");
    const initB = await requireBox(shotB, "shot-b initial");
    const initC = await requireBox(shotC, "shot-c initial");
    expect(initA.x).toBeLessThan(initB.x);
    expect(initC.y).toBeGreaterThan(initA.y + 80);

    // 2a. Unchanged-slot drag snaps back cleanly without changing board order.
    await page.mouse.move(initA.x + initA.width / 2, initA.y + initA.height / 2);
    await page.mouse.down();
    await page.mouse.move(initA.x + initA.width / 2 + 24, initA.y + initA.height / 2 + 12, {
      steps: 6
    });
    await page.mouse.up();

    await expect
      .poll(async () => {
        const cur = await requireBox(shotA, "shot-a after unchanged drag");
        return Math.hypot(cur.x - initA.x, cur.y - initA.y);
      })
      .toBeLessThan(3);

    const unchangedDoc = await fetchStoryboardDocument(request, boardId);
    expect(unchangedDoc.shots.map((s) => s.id)).toEqual(["shot-a", "shot-b", "shot-c"]);

    // 2b. Reorder within scene-1: drag shot-a past shot-b's center.
    await page.mouse.move(initA.x + initA.width / 2, initA.y + initA.height / 2);
    await page.mouse.down();
    await page.mouse.move(initB.x + initB.width * 0.75, initB.y + initB.height / 2, {
      steps: 14
    });
    await page.mouse.up();

    await expect
      .poll(async () => {
        const a = await requireBox(shotA, "shot-a reordered");
        const b = await requireBox(shotB, "shot-b reordered");
        return a.x > b.x;
      })
      .toBe(true);

    await expect
      .poll(async () => {
        const doc = await fetchStoryboardDocument(request, boardId);
        return doc.shots.filter((s) => s.scene_id === "scene-1").map((s) => s.id);
      })
      .toEqual(["shot-b", "shot-a"]);

    // 2c. Reorder across lanes: drag shot-a into scene-2 beside shot-c.
    const movedA = await requireBox(shotA, "shot-a before cross-lane drag");
    const curC = await requireBox(shotC, "shot-c before cross-lane drag");
    await page.mouse.move(movedA.x + movedA.width / 2, movedA.y + movedA.height / 2);
    await page.mouse.down();
    await page.mouse.move(curC.x + curC.width + 60, curC.y + curC.height / 2, {
      steps: 16
    });
    await page.mouse.up();

    await expect
      .poll(async () => {
        const doc = await fetchStoryboardDocument(request, boardId);
        return doc.shots.find((s) => s.id === "shot-a")?.scene_id ?? null;
      })
      .toBe("scene-2");

    await expect
      .poll(async () => {
        const a = await requireBox(shotA, "shot-a in scene-2");
        const c = await requireBox(shotC, "shot-c in scene-2");
        return Math.abs(a.y - c.y) < 4 && a.x > c.x;
      })
      .toBe(true);
  });

  /* --------------------------------------------------------------- Flow 3 */

  test("3. nested wheel scrolling, LinkedNodeView video selection without drag, and portaled SceneClipDialog isolation", async ({
    page,
    request
  }) => {
    const [waveBuf, doorBuf, mp4Buf] = await Promise.all([
      readFile(WAVE_IMG_URL),
      readFile(DOOR_IMG_URL),
      readFile(PRESENTER_MP4_URL)
    ]);
    const wave = await uploadAsset(request, {
      name: "clip-wave.jpg",
      mimeType: "image/jpeg",
      buffer: waveBuf
    });
    const door = await uploadAsset(request, {
      name: "clip-door.jpg",
      mimeType: "image/jpeg",
      buffer: doorBuf
    });
    const video = await uploadAsset(request, {
      name: "presenter.mp4",
      mimeType: "video/mp4",
      buffer: mp4Buf
    });
    const longDocText = Array.from(
      { length: 40 },
      (_, idx) => `Line ${idx + 1}: Scrollable linked document content for wheel isolation.`
    ).join("\n");
    const docAsset = await uploadAsset(request, {
      name: "notes.txt",
      mimeType: "text/plain",
      buffer: Buffer.from(longDocText, "utf8")
    });

    const boardId = await createStoryboard(
      request,
      "Scene Clip Isolation Board",
      baseStoryboardDoc(
        [
          {
            type: "shot",
            id: "clip-shot-1",
            index: 0,
            slug: "Doorway",
            action: "Enters the doorway",
            duration_seconds: 4,
            status: "keyframe_ready",
            keyframe: { type: "image", asset_id: wave.id, uri: `asset://${wave.id}` },
            keyframe_versions: [{ type: "image", asset_id: wave.id, uri: `asset://${wave.id}` }]
          },
          {
            type: "shot",
            id: "clip-shot-2",
            index: 1,
            slug: "Hallway",
            action: "Crosses the hallway",
            duration_seconds: 4,
            status: "keyframe_ready",
            keyframe: { type: "image", asset_id: door.id, uri: `asset://${door.id}` },
            keyframe_versions: [{ type: "image", asset_id: door.id, uri: `asset://${door.id}` }]
          }
        ],
        {
          scene_clips: [
            { id: "clip-1", prompt: "Single handheld move.", shot_ids: ["clip-shot-1", "clip-shot-2"] }
          ]
        }
      )
    );

    const canvasId = await createCanvas(request, {
      title: "Parity Flow 3",
      items: [
        {
          id: "linked-doc",
          type: "linked",
          kind: "document",
          refId: docAsset.id,
          title: "notes.txt",
          contentType: "text/plain",
          x: 60,
          y: 60,
          width: 300,
          height: 200,
          createdBy: "user"
        },
        {
          id: "note-wheel",
          type: "note",
          x: 400,
          y: 60,
          width: 240,
          height: 120,
          content: "Line 1\nLine 2\nLine 3\nLine 4",
          createdBy: "user"
        },
        {
          id: "linked-video",
          type: "linked",
          kind: "asset",
          refId: video.id,
          title: "presenter.mp4",
          contentType: "video/mp4",
          x: 60,
          y: 300,
          width: 300,
          height: 200,
          createdBy: "user"
        },
        {
          id: "strip-clip",
          type: "storyboard-strip",
          storyboardId: boardId,
          x: 420,
          y: 280,
          width: 560,
          height: 300,
          createdBy: "user"
        }
      ],
      viewport: { x: 20, y: 20, zoom: 1 }
    });

    await openCanvas(page, canvasId);

    // 3a. Nested wheel scrolling inside LinkedNodeView textarea keeps viewport fixed.
    const linkedDocTile = itemTile(page, "linked-doc");
    await expect(linkedDocTile.getByText(/Line 1: Scrollable/)).toBeVisible();
    await linkedDocTile.dblclick();
    const docTextarea = linkedDocTile.locator("textarea");
    await expect(docTextarea).toBeVisible();

    const vpBeforeDocWheel = await readViewportTransform(page);
    const docBox = await requireBox(docTextarea, "linked-doc textarea");
    await page.mouse.move(docBox.x + docBox.width / 2, docBox.y + docBox.height / 2);
    await page.mouse.wheel(0, 240);

    await expect
      .poll(() => docTextarea.evaluate((el) => (el as HTMLTextAreaElement).scrollTop))
      .toBeGreaterThan(0);
    expect(await readViewportTransform(page)).toBe(vpBeforeDocWheel);
    await page.keyboard.press("Escape");

    // 3b. Wheel inside active Note textarea does not pan or zoom the canvas.
    const noteTile = itemTile(page, "note-wheel");
    await noteTile.dblclick();
    const noteTextarea = noteTile.locator("textarea");
    await expect(noteTextarea).toBeVisible();

    const vpBeforeNoteWheel = await readViewportTransform(page);
    const noteTaBox = await requireBox(noteTextarea, "note-wheel textarea");
    await page.mouse.move(noteTaBox.x + noteTaBox.width / 2, noteTaBox.y + noteTaBox.height / 2);
    await page.mouse.wheel(0, 180);
    expect(await readViewportTransform(page)).toBe(vpBeforeNoteWheel);
    await page.keyboard.press("Escape");

    // 3c. Clicking a LinkedNodeView video card selects it without starting a drag.
    const videoTile = itemTile(page, "linked-video");
    await expect(videoTile.locator("video")).toBeVisible();
    const videoBefore = await requireBox(videoTile, "linked-video before click");

    // Click inside the video body (upper region, away from bottom controls).
    await page.mouse.click(
      videoBefore.x + videoBefore.width / 2,
      videoBefore.y + videoBefore.height * 0.3
    );
    await expectItemSelected(videoTile, true);

    // Pointer-drag inside the video player body must not move the card.
    await page.mouse.move(
      videoBefore.x + videoBefore.width / 2,
      videoBefore.y + videoBefore.height * 0.3
    );
    await page.mouse.down();
    await page.mouse.move(
      videoBefore.x + videoBefore.width / 2 + 80,
      videoBefore.y + videoBefore.height * 0.3 + 60,
      { steps: 8 }
    );
    await page.mouse.up();

    const videoAfter = await requireBox(videoTile, "linked-video after drag attempt");
    expect(Math.hypot(videoAfter.x - videoBefore.x, videoAfter.y - videoBefore.y)).toBeLessThan(3);

    // 3d. Portaled SceneClipDialog event isolation.
    const clipActionsBtn = page.getByRole("button", { name: "Scene clip actions" });
    await expect(clipActionsBtn).toBeVisible();
    await clipActionsBtn.click();
    await page.getByRole("menuitem").first().click();

    const dialog = page.getByTestId("scene-clip-dialog");
    await expect(dialog).toBeVisible();
    const nodeCountBefore = await page
      .locator("[data-stage-item-id], .react-flow__node")
      .count();
    const vpBeforeDialog = await readViewportTransform(page);

    // Click, double-click, and press tool shortcut keys inside the portaled dialog.
    const dialogBox = await requireBox(dialog, "scene-clip-dialog");
    await page.mouse.click(dialogBox.x + 24, dialogBox.y + 24);
    await page.mouse.dblclick(dialogBox.x + 24, dialogBox.y + 24);
    await page.keyboard.press("p");

    expect(
      await page.locator("[data-stage-item-id], .react-flow__node").count()
    ).toBe(nodeCountBefore);
    expect(await readViewportTransform(page)).toBe(vpBeforeDialog);

    // Close dialog cleanly, then verify pressing "p" inside the portaled dialog
    // did not activate the Pen tool on the canvas behind it.
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    const penBtn = page.getByRole("button", { name: /^Pen/ });
    await expect(penBtn).not.toHaveAttribute("aria-pressed", "true");
  });

  /* --------------------------------------------------------------- Flow 4 */

  test("4. inline text and note autoHeight grow/shrink without dropped keys or focus loss plus live arrow and tag repositioning", async ({
    page,
    request
  }) => {
    const waveBuf = await readFile(WAVE_IMG_URL);
    const wave = await uploadAsset(request, {
      name: "target-wave.jpg",
      mimeType: "image/jpeg",
      buffer: waveBuf
    });

    const canvasId = await createCanvas(request, {
      title: "Parity Flow 4",
      items: [
        {
          id: "txt-auto",
          type: "text",
          x: 100,
          y: 100,
          width: 220,
          height: 32,
          content: "Short",
          createdBy: "user"
        },
        {
          id: "note-auto",
          type: "note",
          x: 100,
          y: 280,
          width: 200,
          height: 76,
          content: "Start",
          createdBy: "user"
        },
        {
          id: "img-target",
          type: "image",
          x: 560,
          y: 260,
          width: 200,
          height: 140,
          mediaKey: "",
          assetId: wave.id,
          createdBy: "user"
        }
      ],
      relationships: [
        {
          id: "rel-note-target",
          source: "note-auto",
          target: "img-target",
          type: "annotation",
          label: "Follow height"
        }
      ],
      tags: { "txt-auto": 1, "note-auto": 2, "img-target": 3, "rel-note-target": 4 },
      nextTag: 5,
      viewport: { x: 40, y: 40, zoom: 1 }
    });

    await openCanvas(page, canvasId);

    const txtTile = itemTile(page, "txt-auto");
    const noteTile = itemTile(page, "note-auto");
    const edgePath = edgeGroup(page, "rel-note-target").locator("path").first();
    await expect(txtTile).toBeVisible();
    await expect(noteTile).toBeVisible();
    await expect(edgePath).toBeVisible();

    // 4a. Text item grows as multi-line content is typed rapidly, keeping focus and all keys.
    const txtInit = await requireBox(txtTile, "txt-auto initial");
    await txtTile.dblclick();
    const txtArea = txtTile.locator("textarea");
    await expect(txtArea).toBeFocused();

    const multiLine = "Line one\nLine two\nLine three\nLine four\nLine five";
    await txtArea.press("ControlOrMeta+a");
    await page.keyboard.type(multiLine, { delay: 0 });
    await expect(txtArea).toBeFocused();
    await expect(txtArea).toHaveValue(multiLine);

    const txtGrown = await requireBox(txtTile, "txt-auto grown");
    expect(txtGrown.height).toBeGreaterThan(txtInit.height + 60);

    // 4b. Deleting lines shrinks the text item back down.
    await txtArea.press("ControlOrMeta+a");
    await page.keyboard.type("Tiny", { delay: 0 });
    await expect(txtArea).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(txtTile.getByText("Tiny")).toBeVisible();

    await expect
      .poll(async () => (await requireBox(txtTile, "txt-auto shrunk")).height)
      .toBeLessThan(txtGrown.height - 40);

    // 4c. Note grows with wrapped paragraph and shrinks when text is deleted or card is widened.
    const noteInit = await requireBox(noteTile, "note-auto initial");
    await noteTile.dblclick();
    const noteArea = noteTile.locator("textarea");
    await expect(noteArea).toBeFocused();

    const longParagraph =
      "The amber lamp reflects across the wet floor tiles while steam rises slowly from the spinning drums near the window.";
    await noteArea.press("ControlOrMeta+a");
    await page.keyboard.type(longParagraph, { delay: 0 });
    await expect(noteArea).toBeFocused();
    await expect(noteArea).toHaveValue(longParagraph);
    await page.keyboard.press("Escape");

    const noteGrown = await requireBox(noteTile, "note-auto grown");
    expect(noteGrown.height).toBeGreaterThan(noteInit.height + 40);

    // Verify arrow path updated with the note's grown geometry, and hover tag aligns.
    const edgePathBeforeMove = await edgePath.getAttribute("d");
    expect(edgePathBeforeMove).toBeTruthy();

    // Widen the note via its right resize handle to check reflow + shrinking.
    await noteTile.click();
    const rightHandle = noteTile
      .locator(".react-flow__resize-control.right, [data-stage-resize-handle='e']")
      .first();
    const rhBox = await requireBox(rightHandle, "note right resize handle");
    await page.mouse.move(rhBox.x + rhBox.width / 2, rhBox.y + rhBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(rhBox.x + rhBox.width / 2 + 240, rhBox.y + rhBox.height / 2, {
      steps: 10
    });
    await page.mouse.up();

    const noteWidened = await requireBox(noteTile, "note-auto widened");
    expect(noteWidened.width).toBeGreaterThan(noteGrown.width + 180);

    // Delete most text from note -> shrinks back down.
    await noteTile.dblclick();
    const noteArea2 = noteTile.locator("textarea");
    await expect(noteArea2).toBeFocused();
    await noteArea2.press("ControlOrMeta+a");
    await page.keyboard.type("Brief", { delay: 0 });
    await page.keyboard.press("Escape");

    await expect
      .poll(async () => (await requireBox(noteTile, "note-auto shrunk")).height)
      .toBeLessThan(noteGrown.height - 20);

    // 4d. Live arrow and tag repositioning mid-drag while mouse is held down,
    // cancellation restoration on Escape, and final committed position.
    const noteBeforeDrag = await requireBox(noteTile, "note-auto before drag");
    const edgePathBeforeDrag = await edgePath.getAttribute("d");
    expect(edgePathBeforeDrag).toBeTruthy();

    // Hover note so its tag is visible before and throughout the drag.
    await page.mouse.move(
      noteBeforeDrag.x + noteBeforeDrag.width / 2,
      noteBeforeDrag.y + noteBeforeDrag.height / 2
    );
    const noteTag = page.getByTestId("canvas-tag-2");
    await expect(noteTag).toBeVisible();
    const tagBefore = await requireBox(noteTag, "canvas-tag-2 before drag");

    // Drag note downward by 120px and assert live note, tag, and arrow movement
    // BEFORE releasing the mouse button.
    await page.mouse.down();
    await page.mouse.move(
      noteBeforeDrag.x + noteBeforeDrag.width / 2,
      noteBeforeDrag.y + noteBeforeDrag.height / 2 + 120,
      { steps: 10 }
    );

    const noteMidDrag = await requireBox(noteTile, "note-auto mid-drag");
    expect(noteMidDrag.y).toBeGreaterThan(noteBeforeDrag.y + 100);
    await expect(noteTag).toBeVisible();
    const tagMidDrag = await requireBox(noteTag, "canvas-tag-2 mid-drag");
    expect(tagMidDrag.y).toBeGreaterThan(tagBefore.y + 100);
    expect(Math.abs(tagMidDrag.x - noteMidDrag.x)).toBeLessThan(3);
    const edgePathMidDrag = await edgePath.getAttribute("d");
    expect(edgePathMidDrag).not.toBe(edgePathBeforeDrag);

    // Cancel the drag with Escape while mouse button is still down: note, tag,
    // and arrow must all restore to their pre-drag positions.
    await page.keyboard.press("Escape");
    await page.mouse.up();

    await expect
      .poll(async () => {
        const cur = await requireBox(noteTile, "note-auto after Escape cancel");
        return Math.hypot(cur.x - noteBeforeDrag.x, cur.y - noteBeforeDrag.y);
      })
      .toBeLessThan(3);
    await expect
      .poll(() => edgePath.getAttribute("d"))
      .toBe(edgePathBeforeDrag);
    await page.mouse.move(
      noteBeforeDrag.x + noteBeforeDrag.width / 2,
      noteBeforeDrag.y + noteBeforeDrag.height / 2
    );
    await expect(noteTag).toBeVisible();
    await expect
      .poll(async () => {
        const cur = await requireBox(noteTag, "canvas-tag-2 after Escape cancel");
        return Math.hypot(cur.x - tagBefore.x, cur.y - tagBefore.y);
      })
      .toBeLessThan(3);

    // Repeat the drag and commit on mouse-up: note, tag, and arrow stay moved.
    await page.mouse.down();
    await page.mouse.move(
      noteBeforeDrag.x + noteBeforeDrag.width / 2,
      noteBeforeDrag.y + noteBeforeDrag.height / 2 + 120,
      { steps: 10 }
    );
    const noteCommitMidDrag = await requireBox(noteTile, "note-auto second mid-drag");
    expect(noteCommitMidDrag.y).toBeGreaterThan(noteBeforeDrag.y + 100);
    await page.mouse.up();

    const noteAfterDrag = await requireBox(noteTile, "note-auto after drag");
    expect(noteAfterDrag.y).toBeGreaterThan(noteBeforeDrag.y + 100);
    await page.mouse.move(
      noteAfterDrag.x + noteAfterDrag.width / 2,
      noteAfterDrag.y + noteAfterDrag.height / 2
    );
    await expect(noteTag).toBeVisible();
    const tagAfter = await requireBox(noteTag, "canvas-tag-2 after drag");
    expect(tagAfter.y).toBeGreaterThan(tagBefore.y + 100);
    expect(Math.abs(tagAfter.x - noteAfterDrag.x)).toBeLessThan(3);

    const edgePathAfterMove = await edgePath.getAttribute("d");
    expect(edgePathAfterMove).not.toBe(edgePathBeforeDrag);
  });

  /* --------------------------------------------------------------- Flow 5 */

  test("5. pen stroke on TakeNode (canvasToScreen + pointerType) and attached ink stroke-only hit-testing at zoom 2 with clickable words", async ({
    page,
    request
  }) => {
    const [waveBuf, mp4Buf] = await Promise.all([
      readFile(WAVE_IMG_URL),
      readFile(PRESENTER_MP4_URL)
    ]);
    const wave = await uploadAsset(request, {
      name: "ink-wave.jpg",
      mimeType: "image/jpeg",
      buffer: waveBuf
    });
    const video = await uploadAsset(request, {
      name: "take-presenter.mp4",
      mimeType: "video/mp4",
      buffer: mp4Buf
    });

    const clipObj = {
      type: "video",
      asset_id: video.id,
      uri: `asset://${video.id}`,
      duration: 5
    };
    const boardId = await createStoryboard(
      request,
      "Take Pen Board",
      baseStoryboardDoc([
        {
          type: "shot",
          id: "shot-take",
          index: 0,
          slug: "Presenter",
          action: "Presenter speaks to camera",
          status: "rendered",
          clip: clipObj,
          clip_versions: [clipObj]
        }
      ])
    );

    // 5a. Pen stroke on TakeNode (mouse pointer opens note editor; touch does not).
    const takeCanvasId = await createCanvas(request, {
      title: "Parity Flow 5a Take",
      items: [
        {
          id: "take-1",
          type: "take",
          storyboardId: boardId,
          shotId: "shot-take",
          assetId: video.id,
          x: 100,
          y: 80,
          width: 480,
          height: 400,
          createdBy: "user"
        }
      ],
      viewport: { x: 40, y: 20, zoom: 1 }
    });

    await openCanvas(page, takeCanvasId);

    const takePicture = page.locator('[data-take-picture="take-1"]');
    await expect(takePicture.locator("video")).toBeVisible();
    const picBox = await requireBox(takePicture, "take-1 picture");

    // Select pen tool and draw a mouse stroke across the take picture.
    await page.getByRole("button", { name: /^Pen/ }).click();
    await page.mouse.move(picBox.x + picBox.width * 0.25, picBox.y + picBox.height * 0.35);
    await page.mouse.down();
    await page.mouse.move(picBox.x + picBox.width * 0.7, picBox.y + picBox.height * 0.6, {
      steps: 10
    });
    await page.mouse.up();

    // No loose ink node was added to the canvas; instead a take note was created and opened for editing.
    await expect(
      page.locator('.react-flow__node-ink, [data-stage-item-id][data-kind="ink"]')
    ).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Select/ })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    const takeNoteInput = page
      .locator('input[aria-label^="Note at "], textarea[aria-label^="Note at "]')
      .first();
    await expect(takeNoteInput).toBeFocused();
    await page.keyboard.type("Brighter key light");
    await page.keyboard.press("Enter");

    await expect
      .poll(async () => {
        const doc = await fetchStoryboardDocument(request, boardId);
        const notes = doc.shots.find((s) => s.id === "shot-take")?.take_notes ?? [];
        return notes.find((n) => n.text === "Brighter key light")?.marks?.[0]?.kind ?? null;
      })
      .toBe("stroke");

    // 5b. Attached ink stroke on an image at zoom: 2 — stroke-only hit-testing,
    // empty interior non-hit, touch pointerType skips words editor, and clickable inline words.
    const inkCanvasId = await createCanvas(request, {
      title: "Parity Flow 5b Ink Zoom 2",
      items: [
        {
          id: "img-ink-host",
          type: "image",
          x: 60,
          y: 40,
          width: 320,
          height: 220,
          mediaKey: "",
          assetId: wave.id,
          createdBy: "user"
        },
        {
          id: "ink-attached",
          type: "ink",
          parentId: "img-ink-host",
          x: 30,
          y: 20,
          width: 220,
          height: 160,
          // L-shaped stroke along top and right edges; bottom-left interior is empty.
          points: [
            [0, 0],
            [220, 0],
            [220, 160]
          ],
          color: "red",
          text: "Warm rim",
          createdBy: "user"
        }
      ],
      viewport: { x: 60, y: 40, zoom: 2 }
    });

    await openCanvas(page, inkCanvasId);

    const imgHost = itemTile(page, "img-ink-host");
    const inkTile = itemTile(page, "ink-attached");
    await expect(imgHost).toBeVisible();
    await expect(inkTile).toBeVisible();
    const inkBox = await requireBox(inkTile, "ink-attached at zoom 2");
    // At zoom 2, the 220x160 ink box renders at ~440x320 screen px.
    expect(inkBox.width).toBeGreaterThan(420);

    // Click the empty interior of the L-shaped stroke (bottom-left quadrant):
    // must NOT select the ink item (selects underlying image instead).
    await page.mouse.click(
      inkBox.x + inkBox.width * 0.25,
      inkBox.y + inkBox.height * 0.75
    );
    await expectItemSelected(inkTile, false);
    await expectItemSelected(imgHost, true);

    // Click on the actual rendered stroke path (offset 2px inside the 8px-wide
    // thick stroke at zoom 2): MUST select the ink item.
    const strokePoint = await inkTile.locator("svg path").last().evaluate((el) => {
      const path = el as SVGPathElement;
      const len = path.getTotalLength();
      const pt = path.getPointAtLength(len * 0.3);
      const ctm = path.getScreenCTM();
      if (!ctm) {
        throw new Error("Missing CTM for ink stroke path");
      }
      const screen = pt.matrixTransform(ctm);
      return { x: screen.x, y: screen.y + 2 };
    });
    await page.mouse.click(strokePoint.x, strokePoint.y);
    await expectItemSelected(inkTile, true);

    // Double-click the inline ink words pill to open inline editing.
    const wordsPill = inkTile.getByText("Warm rim");
    await expect(wordsPill).toBeVisible();
    await wordsPill.dblclick();
    const wordsInput = inkTile.getByLabel("Words for this stroke");
    await expect(wordsInput).toBeVisible();
    await expect(wordsInput).toBeFocused();
    await wordsInput.fill("Cooler fill");
    await wordsInput.press("Enter");
    await expect(inkTile.getByText("Cooler fill")).toBeVisible();

    // Drawing with a real touch pointer creates an ink stroke without auto-opening the words input.
    await page.getByRole("button", { name: /^Pen/ }).click();
    const imgBox = await requireBox(imgHost, "img-ink-host");
    const cdp = await page.context().newCDPSession(page);
    const sx = Math.round(imgBox.x + 40);
    const sy = Math.round(imgBox.y + imgBox.height - 60);
    const mx = Math.round(imgBox.x + 100);
    const my = Math.round(imgBox.y + imgBox.height - 45);
    const ex = Math.round(imgBox.x + 160);
    const ey = Math.round(imgBox.y + imgBox.height - 30);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: sx, y: sy, id: 1 }]
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: mx, y: my, id: 1 }]
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: ex, y: ey, id: 1 }]
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: []
    });
    await cdp.detach();

    await expect(
      page.locator('.react-flow__node-ink, [data-stage-item-id][data-kind="ink"]')
    ).toHaveCount(2);
    await expect(page.getByLabel("Words for this stroke")).toHaveCount(0);
  });

  /* --------------------------------------------------------------- Flow 6 */

  test("6. raised edges above frames and items, edge hit-path selection, empty-canvas clear, label editing, and Delete removal", async ({
    page,
    request
  }) => {
    const [waveBuf, doorBuf] = await Promise.all([
      readFile(WAVE_IMG_URL),
      readFile(DOOR_IMG_URL)
    ]);
    const wave = await uploadAsset(request, {
      name: "edge-wave.jpg",
      mimeType: "image/jpeg",
      buffer: waveBuf
    });
    const door = await uploadAsset(request, {
      name: "edge-door.jpg",
      mimeType: "image/jpeg",
      buffer: doorBuf
    });

    const canvasId = await createCanvas(request, {
      title: "Parity Flow 6",
      items: [
        {
          id: "frame-bg",
          type: "frame",
          x: 60,
          y: 60,
          width: 780,
          height: 360,
          title: "Lighting sequence",
          createdBy: "user"
        },
        {
          id: "img-left",
          type: "image",
          x: 100,
          y: 150,
          width: 180,
          height: 140,
          mediaKey: "",
          assetId: wave.id,
          createdBy: "user"
        },
        {
          id: "note-mid",
          type: "note",
          x: 360,
          y: 160,
          width: 160,
          height: 110,
          content: "Obstacle under arrow",
          createdBy: "user"
        },
        {
          id: "img-right",
          type: "image",
          x: 600,
          y: 150,
          width: 180,
          height: 140,
          mediaKey: "",
          assetId: door.id,
          createdBy: "user"
        }
      ],
      relationships: [
        {
          id: "rel-raised",
          source: "img-left",
          target: "img-right",
          type: "annotation"
        }
      ],
      viewport: { x: 40, y: 40, zoom: 1 }
    });

    await openCanvas(page, canvasId);

    const edge = edgeGroup(page, "rel-raised");
    const hitPath = edgeHitPath(page, "rel-raised");
    const frameTile = itemTile(page, "frame-bg");
    const midNote = itemTile(page, "note-mid");
    await expect(edge).toBeVisible();
    await expect(hitPath).toBeVisible();

    // Verify the edge paints above frame-bg and note-mid.
    const midpoint = await hitPath.evaluate((el) => {
      const path = el as SVGPathElement;
      const len = path.getTotalLength();
      const pt = path.getPointAtLength(len * 0.5);
      const ctm = path.getScreenCTM();
      if (!ctm) {
        throw new Error("Missing CTM for edge hit path");
      }
      const screen = pt.matrixTransform(ctm);
      return { x: screen.x, y: screen.y };
    });

    const topHitInfo = await page.evaluate(({ x, y }) => {
      const stack = document.elementsFromPoint(x, y);
      const edgeIdx = stack.findIndex(
        (el) =>
          el.classList.contains("react-flow__edge-interaction") ||
          el.closest("[data-edge-id='rel-raised']") !== null
      );
      const frameIdx = stack.findIndex(
        (el) =>
          el.getAttribute("data-id") === "frame-bg" ||
          el.getAttribute("data-stage-item-id") === "frame-bg"
      );
      const noteIdx = stack.findIndex(
        (el) =>
          el.getAttribute("data-id") === "note-mid" ||
          el.getAttribute("data-stage-item-id") === "note-mid"
      );
      return { edgeIdx, frameIdx, noteIdx };
    }, midpoint);

    expect(topHitInfo.edgeIdx).toBeGreaterThanOrEqual(0);
    if (topHitInfo.frameIdx >= 0) {
      expect(topHitInfo.edgeIdx).toBeLessThan(topHitInfo.frameIdx);
    }
    if (topHitInfo.noteIdx >= 0) {
      expect(topHitInfo.edgeIdx).toBeLessThan(topHitInfo.noteIdx);
    }

    // Record positions before clicking the edge hit path.
    const frameBefore = await requireBox(frameTile, "frame-bg before edge click");
    const noteBefore = await requireBox(midNote, "note-mid before edge click");

    // Clicking the edge hit path selects the edge without triggering empty-canvas click/drag.
    await page.mouse.click(midpoint.x, midpoint.y);
    await expectEdgeSelected(edge, true);
    await expect(page.getByText("Double-click to label")).toBeVisible();
    await expectItemSelected(frameTile, false);
    await expectItemSelected(midNote, false);

    const frameAfter = await requireBox(frameTile, "frame-bg after edge click");
    const noteAfter = await requireBox(midNote, "note-mid after edge click");
    expect(Math.hypot(frameAfter.x - frameBefore.x, frameAfter.y - frameBefore.y)).toBeLessThan(2);
    expect(Math.hypot(noteAfter.x - noteBefore.x, noteAfter.y - noteBefore.y)).toBeLessThan(2);

    // Clicking empty canvas clears edge selection.
    await page.mouse.click(1200, 700);
    await expectEdgeSelected(edge, false);
    await expect(page.getByText("Double-click to label")).toHaveCount(0);

    // Re-select edge, double-click label chip, and edit label.
    await page.mouse.click(midpoint.x, midpoint.y);
    const labelChip = page.getByText("Double-click to label");
    await expect(labelChip).toBeVisible();
    await labelChip.dblclick();
    const labelInput = page.getByPlaceholder("Label");
    await expect(labelInput).toBeVisible();
    await expect(labelInput).toBeFocused();
    await labelInput.fill("Match rim light");
    await labelInput.press("Enter");
    await expect(page.getByText("Match rim light")).toBeVisible();

    // Capture baseline full-window screenshot of React Flow Creative Canvas when requested.
    if (BASELINE_SCREENSHOT_PATH) {
      await page.screenshot({ path: BASELINE_SCREENSHOT_PATH });
    }

    // Re-select edge and press Delete to remove it.
    await page.mouse.click(midpoint.x, midpoint.y);
    await expectEdgeSelected(edge, true);
    await page.keyboard.press("Delete");
    await expect(edge).toHaveCount(0);
    await expect(page.getByText("Match rim light")).toHaveCount(0);
  });

  /* --------------------------------------------------------------- Flow 7 */

  test("7. screen-to-capture pixel alignment (canvasCapture vs rendered DOM and CanvasTagLayer) across zoom 0.5, 1, and 2", async ({
    page,
    request
  }) => {
    const cases = [
      { zoom: 0.5, vx: 220, vy: 160 },
      { zoom: 1, vx: 160, vy: 120 },
      { zoom: 2, vx: -120, vy: -80 }
    ] as const;

    for (const { zoom, vx, vy } of cases) {
      const canvasId = await createCanvas(request, {
        title: `Parity Flow 7 Zoom ${zoom}`,
        items: [
          {
            id: "note-align",
            type: "note",
            x: 240,
            y: 180,
            width: 240,
            height: 140,
            // Multi-line content keeps measured height >= 110px so even at zoom 0.5
            // the note stays well above MIN_TAGGED_EDGE (24px).
            content:
              "Alignment reference card\nSecond line for stable height\nThird line for zoom 0.5\nFourth line",
            createdBy: "user"
          }
        ],
        tags: { "note-align": 7 },
        nextTag: 8,
        viewport: { x: vx, y: vy, zoom }
      });

      await openCanvas(page, canvasId);

      const container = page.locator('[data-workflow-editor="true"]');
      const noteTile = itemTile(page, "note-align");
      await expect(noteTile).toBeVisible();

      // Focus bottom composer and enter draft text so CanvasTagLayer and
      // CanvasViewPreview (plus its preview dialog) stay mounted on focus shift.
      const bottomInput = page.locator('input[placeholder*="Ask"]');
      await bottomInput.click();
      await bottomInput.fill("align check");

      const tagEl = page.getByTestId("canvas-tag-7");
      await expect(tagEl).toBeVisible();

      const cBox = await requireBox(container, `container zoom=${zoom}`);
      const domNote = await requireBox(noteTile, `note-align DOM zoom=${zoom}`);
      const domTag = await requireBox(tagEl, `canvas-tag-7 DOM zoom=${zoom}`);

      // Verify CanvasTagLayer aligns with the rendered DOM tile at fixed screen height (20px).
      expect(Math.abs(domTag.x - domNote.x)).toBeLessThan(3);
      expect(Math.abs(domNote.y - (domTag.y + domTag.height) - 2)).toBeLessThan(3);
      expect(Math.abs(domTag.height - 20)).toBeLessThan(2);

      // Open the live canvasCapture output ("What the agent gets") and locate the
      // amber note fill (#ffd977) and yellow tag fill (#ffe600) in pixels.
      const previewBtn = page.getByRole("button", { name: "Show what the agent gets" });
      await expect(previewBtn).toBeVisible();
      await previewBtn.click();

      const captureImg = page.getByAltText("The visible canvas");
      await expect(captureImg).toBeVisible();
      const dataUrl = await captureImg.getAttribute("src");
      expect(dataUrl).toMatch(/^data:image\/jpeg;base64,/);

      const captured = await page.evaluate(async (src: string) => {
        const img = new Image();
        img.src = src;
        await img.decode();
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          throw new Error("2d context unavailable");
        }
        ctx.drawImage(img, 0, 0);
        const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);

        const noteRowCounts = new Int32Array(height);
        const noteColCounts = new Int32Array(width);
        const tagRowCounts = new Int32Array(height);
        const tagColCounts = new Int32Array(width);
        let noteCount = 0;
        let tagCount = 0;

        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const idx = (y * width + x) * 4;
            const r = data[idx];
            const g = data[idx + 1];
            const b = data[idx + 2];
            // Note panel (#ffd977 -> r~255, g~217, b~119)
            if (r > 230 && g > 195 && g < 232 && b > 95 && b < 145) {
              noteCount += 1;
              noteRowCounts[y] += 1;
              noteColCounts[x] += 1;
            }
            // Tag badge (#ffe600 -> r~255, g~230, b~0)
            if (r > 220 && g > 200 && b < 50) {
              tagCount += 1;
              tagRowCounts[y] += 1;
              tagColCounts[x] += 1;
            }
          }
        }
        const boundsFromHist = (
          rows: Int32Array,
          cols: Int32Array,
          minRowPx: number,
          minColPx: number
        ) => {
          let minY = height;
          let maxY = -1;
          for (let y = 0; y < height; y++) {
            if (rows[y] >= minRowPx) {
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
          let minX = width;
          let maxX = -1;
          for (let x = 0; x < width; x++) {
            if (cols[x] >= minColPx) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
            }
          }
          return { minX, minY, maxX, maxY };
        };
        return {
          width,
          height,
          noteBounds: { ...boundsFromHist(noteRowCounts, noteColCounts, 20, 20), count: noteCount },
          tagBounds: { ...boundsFromHist(tagRowCounts, tagColCounts, 4, 4), count: tagCount }
        };
      }, dataUrl!);

      expect(captured.noteBounds.count).toBeGreaterThan(200);
      expect(captured.tagBounds.count).toBeGreaterThan(40);

      // Compare normalized capture rect against normalized DOM rect (in screen pixels).
      const capNoteScreen = {
        x: (captured.noteBounds.minX / captured.width) * cBox.width,
        y: (captured.noteBounds.minY / captured.height) * cBox.height,
        w: ((captured.noteBounds.maxX - captured.noteBounds.minX + 1) / captured.width) * cBox.width,
        h: ((captured.noteBounds.maxY - captured.noteBounds.minY + 1) / captured.height) * cBox.height
      };
      const domNoteRel = {
        x: domNote.x - cBox.x,
        y: domNote.y - cBox.y,
        w: domNote.width,
        h: domNote.height
      };
      const capTagScreen = {
        x: (captured.tagBounds.minX / captured.width) * cBox.width,
        y: (captured.tagBounds.minY / captured.height) * cBox.height
      };
      const domTagRel = {
        x: domTag.x - cBox.x,
        y: domTag.y - cBox.y
      };

      expect(Math.abs(capNoteScreen.x - domNoteRel.x)).toBeLessThan(6);
      expect(Math.abs(capNoteScreen.y - domNoteRel.y)).toBeLessThan(6);
      expect(Math.abs(capNoteScreen.w - domNoteRel.w)).toBeLessThan(8);
      // Tag top-left in capture aligns with DOM CanvasTagLayer top-left.
      expect(Math.abs(capTagScreen.x - domTagRel.x)).toBeLessThan(6);
      expect(Math.abs(capTagScreen.y - domTagRel.y)).toBeLessThan(6);

      // On zoom === 1, wheel-pan the viewport and verify the settled camera
      // reaches the persisted store so the next agent capture tracks the wheel pan.
      if (zoom === 1) {
        await page.keyboard.press("Escape");
        await expect(captureImg).toHaveCount(0);
        await expect(page.locator(".MuiModal-root")).toHaveCount(0);

        await page.mouse.move(cBox.x + 120, cBox.y + 120);
        await page.mouse.wheel(120, 80);

        await expect
          .poll(async () => {
            const moved = await requireBox(noteTile, "note-align DOM after wheel pan");
            return Math.hypot(moved.x - domNote.x, moved.y - domNote.y);
          })
          .toBeGreaterThan(40);

        const domNoteAfterWheel = await requireBox(noteTile, "note-align DOM after wheel pan");
        const domTagAfterWheel = await requireBox(tagEl, "canvas-tag-7 DOM after wheel pan");

        // Wait for wheel end settlement + preview capture redraw.
        await page.waitForTimeout(450);
        await previewBtn.click();
        await expect(captureImg).toBeVisible();
        const wheelDataUrl = await captureImg.getAttribute("src");
        expect(wheelDataUrl).toMatch(/^data:image\/jpeg;base64,/);

        const wheelCaptured = await page.evaluate(async (src: string) => {
          const img = new Image();
          img.src = src;
          await img.decode();
          const canvas = document.createElement("canvas");
          canvas.width = img.naturalWidth;
          canvas.height = img.naturalHeight;
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            throw new Error("2d context unavailable");
          }
          ctx.drawImage(img, 0, 0);
          const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const noteRowCounts = new Int32Array(height);
          const noteColCounts = new Int32Array(width);
          const tagRowCounts = new Int32Array(height);
          const tagColCounts = new Int32Array(width);
          for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
              const idx = (y * width + x) * 4;
              const r = data[idx];
              const g = data[idx + 1];
              const b = data[idx + 2];
              if (r > 230 && g > 195 && g < 232 && b > 95 && b < 145) {
                noteRowCounts[y] += 1;
                noteColCounts[x] += 1;
              }
              if (r > 220 && g > 200 && b < 50) {
                tagRowCounts[y] += 1;
                tagColCounts[x] += 1;
              }
            }
          }
          const minPos = (arr: Int32Array, minPx: number) => {
            for (let i = 0; i < arr.length; i++) {
              if (arr[i] >= minPx) return i;
            }
            return -1;
          };
          return {
            width,
            height,
            noteMinX: minPos(noteColCounts, 20),
            noteMinY: minPos(noteRowCounts, 20),
            tagMinX: minPos(tagColCounts, 4),
            tagMinY: minPos(tagRowCounts, 4)
          };
        }, wheelDataUrl!);

        const wheelCapNoteX = (wheelCaptured.noteMinX / wheelCaptured.width) * cBox.width;
        const wheelCapNoteY = (wheelCaptured.noteMinY / wheelCaptured.height) * cBox.height;
        const wheelCapTagX = (wheelCaptured.tagMinX / wheelCaptured.width) * cBox.width;
        const wheelCapTagY = (wheelCaptured.tagMinY / wheelCaptured.height) * cBox.height;
        expect(Math.abs(wheelCapNoteX - (domNoteAfterWheel.x - cBox.x))).toBeLessThan(6);
        expect(Math.abs(wheelCapNoteY - (domNoteAfterWheel.y - cBox.y))).toBeLessThan(6);
        expect(Math.abs(wheelCapTagX - (domTagAfterWheel.x - cBox.x))).toBeLessThan(6);
        expect(Math.abs(wheelCapTagY - (domTagAfterWheel.y - cBox.y))).toBeLessThan(6);
      }
    }
  });

  /* --------------------------------------------------------------- Flow 8 */

  test("8. single undo step per gesture, Delete after select-all / paste / SelectionBar click, and zero duplicate Cmd/Ctrl+Z, Delete, or Escape firing", async ({
    page,
    request
  }) => {
    const waveBuf = await readFile(WAVE_IMG_URL);
    const wave = await uploadAsset(request, {
      name: "undo-wave.jpg",
      mimeType: "image/jpeg",
      buffer: waveBuf
    });

    const canvasId = await createCanvas(request, {
      title: "Parity Flow 8",
      items: [
        {
          id: "note-u1",
          type: "note",
          x: 100,
          y: 120,
          width: 180,
          height: 100,
          content: "First note",
          createdBy: "user"
        },
        {
          id: "note-u2",
          type: "note",
          x: 360,
          y: 120,
          width: 180,
          height: 100,
          content: "Second note",
          createdBy: "user"
        },
        {
          id: "img-u3",
          type: "image",
          x: 620,
          y: 120,
          width: 200,
          height: 140,
          mediaKey: "",
          assetId: wave.id,
          createdBy: "user"
        }
      ],
      viewport: { x: 40, y: 40, zoom: 1 }
    });

    await openCanvas(page, canvasId);

    const n1 = itemTile(page, "note-u1");
    const n2 = itemTile(page, "note-u2");
    const img3 = itemTile(page, "img-u3");
    await expect(n1).toBeVisible();
    await expect(n2).toBeVisible();
    await expect(img3).toBeVisible();

    const n1Init = await requireBox(n1, "note-u1 initial");
    const n2Init = await requireBox(n2, "note-u2 initial");

    // 8a. Two multi-step drags -> single undo step per gesture + no duplicate Cmd/Ctrl+Z.
    await page.mouse.move(n1Init.x + n1Init.width / 2, n1Init.y + n1Init.height / 2);
    await page.mouse.down();
    await page.mouse.move(n1Init.x + n1Init.width / 2 + 120, n1Init.y + n1Init.height / 2 + 70, {
      steps: 10
    });
    await page.mouse.up();
    const n1Moved = await requireBox(n1, "note-u1 moved");
    expect(n1Moved.x).toBeGreaterThan(n1Init.x + 100);

    await page.mouse.move(n2Init.x + n2Init.width / 2, n2Init.y + n2Init.height / 2);
    await page.mouse.down();
    await page.mouse.move(n2Init.x + n2Init.width / 2 + 90, n2Init.y + n2Init.height / 2 + 60, {
      steps: 10
    });
    await page.mouse.up();
    const n2Moved = await requireBox(n2, "note-u2 moved");
    expect(n2Moved.x).toBeGreaterThan(n2Init.x + 70);

    // One Cmd/Ctrl+Z undoes ONLY the second drag (not both).
    await page.keyboard.press("ControlOrMeta+z");
    await expect
      .poll(async () => {
        const cur = await requireBox(n2, "note-u2 after 1st undo");
        return Math.hypot(cur.x - n2Init.x, cur.y - n2Init.y);
      })
      .toBeLessThan(3);
    const n1AfterFirstUndo = await requireBox(n1, "note-u1 after 1st undo");
    expect(Math.hypot(n1AfterFirstUndo.x - n1Moved.x, n1AfterFirstUndo.y - n1Moved.y)).toBeLessThan(3);

    // Second Cmd/Ctrl+Z undoes the first drag.
    await page.keyboard.press("ControlOrMeta+z");
    await expect
      .poll(async () => {
        const cur = await requireBox(n1, "note-u1 after 2nd undo");
        return Math.hypot(cur.x - n1Init.x, cur.y - n1Init.y);
      })
      .toBeLessThan(3);

    // 8b. Zero duplicate Escape firing: select note-u1, switch to pen tool, press Escape once
    // -> resets tool to select while keeping note-u1 selected; second Escape clears selection.
    await n1.click();
    await expectItemSelected(n1, true);
    await page.keyboard.press("p");
    await expect(page.getByRole("button", { name: /^Pen/ })).toHaveAttribute("aria-pressed", "true");

    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: /^Select/ })).toHaveAttribute("aria-pressed", "true");
    await expectItemSelected(n1, true);

    await page.keyboard.press("Escape");
    await expectItemSelected(n1, false);

    // 8c. Focused-unselected Space toggles selection without panning the viewport.
    await n1.focus();
    await expect(n1).toBeFocused();
    const vpBeforeSpace = await readViewportTransform(page);
    await page.keyboard.press("Space");
    await expectItemSelected(n1, true);
    expect(await readViewportTransform(page)).toBe(vpBeforeSpace);
    await page.keyboard.press("Space");
    await expectItemSelected(n1, false);
    expect(await readViewportTransform(page)).toBe(vpBeforeSpace);

    // 8d. Focused-unselected Enter selects the item and opens a single composer
    // without also entering inline note editing.
    await expectItemSelected(n2, false);
    await n2.focus();
    await expect(n2).toBeFocused();
    await page.keyboard.press("Enter");
    await expectItemSelected(n2, true);
    const composerPrompt = page.locator('textarea[placeholder^="Describe "]');
    await expect(composerPrompt).toHaveCount(1);
    await expect(composerPrompt).toBeVisible();
    await expect(n2.locator("textarea")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(composerPrompt).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expectItemSelected(n2, false);

    // 8e. Delete works immediately after pasting text onto the canvas.
    await page.evaluate(() => {
      const dt = new DataTransfer();
      dt.setData("text/plain", "Pasted parity note");
      window.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    });
    const pasted = page.getByText("Pasted parity note");
    await expect(pasted).toBeVisible();
    await page.keyboard.press("Delete");
    await expect(pasted).toHaveCount(0);

    // 8d. Delete works after clicking a SelectionBar button (Pick this take on img-u3).
    await img3.click();
    await expectItemSelected(img3, true);
    const pickBtn = page.getByRole("button", { name: /Pick this take/ });
    await expect(pickBtn).toBeVisible();
    await pickBtn.click();
    await expect(img3.getByText("Picked")).toBeVisible();
    await page.keyboard.press("Delete");
    await expect(img3).toHaveCount(0);

    // Undo restores img-u3 (one undo step for delete), then Cmd/Ctrl+A + Delete clears all items.
    await page.keyboard.press("ControlOrMeta+z");
    await expect(img3).toBeVisible();

    await page.keyboard.press("ControlOrMeta+a");
    await expectItemSelected(n1, true);
    await expectItemSelected(n2, true);
    await expectItemSelected(img3, true);
    await page.keyboard.press("Delete");
    await expect(n1).toHaveCount(0);
    await expect(n2).toHaveCount(0);
    await expect(img3).toHaveCount(0);
  });

  /* --------------------------------------------------------------- Flow 9 */

  test("9. right-button pan moves viewport and suppresses contextmenu while preserving native contextmenu in text inputs", async ({
    page,
    request
  }) => {
    const canvasId = await createCanvas(request, {
      title: "Parity Flow 9 Right Pan",
      items: [
        {
          id: "note-pan",
          type: "note",
          x: 240,
          y: 180,
          width: 240,
          height: 110,
          content: "Right-pan contextmenu check",
          createdBy: "user"
        }
      ],
      viewport: { x: 40, y: 40, zoom: 1 }
    });

    await openCanvas(page, canvasId);

    const noteTile = itemTile(page, "note-pan");
    await expect(noteTile).toBeVisible();
    const beforeNote = await requireBox(noteTile, "note-pan before right-button pan");
    const vpBefore = await readViewportTransform(page);

    // Track contextmenu defaultPrevented on viewport vs active textarea.
    const canvasContextPrevented = await page.evaluate(() => {
      const viewport =
        document.querySelector(".nt-stage-viewport") ??
        document.querySelector(".react-flow__pane");
      if (!viewport) {
        throw new Error("Viewport element not found");
      }
      const ev = new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: 900,
        clientY: 500
      });
      viewport.dispatchEvent(ev);
      return ev.defaultPrevented;
    });
    expect(canvasContextPrevented).toBe(true);

    // Right-button drag on empty canvas pans the viewport smoothly.
    await page.mouse.move(900, 500);
    await page.mouse.down({ button: "right" });
    await page.mouse.move(1040, 590, { steps: 10 });
    await page.mouse.up({ button: "right" });

    expect(await readViewportTransform(page)).not.toBe(vpBefore);
    const afterNote = await requireBox(noteTile, "note-pan after right-button pan");
    expect(afterNote.x).toBeGreaterThan(beforeNote.x + 100);
    expect(afterNote.y).toBeGreaterThan(beforeNote.y + 60);

    // Double-click note to open textarea; native contextmenu inside textarea must NOT be prevented.
    await noteTile.dblclick();
    const textarea = noteTile.locator("textarea");
    await expect(textarea).toBeVisible();
    const textareaContextPrevented = await textarea.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const ev = new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: rect.left + 12,
        clientY: rect.top + 12
      });
      el.dispatchEvent(ev);
      return ev.defaultPrevented;
    });
    expect(textareaContextPrevented).toBe(false);
  });
});
