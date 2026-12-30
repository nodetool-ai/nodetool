import assert from "node:assert/strict";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, until, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import {
	BROWSER_SKIP,
	type Browser,
	DESKTOP,
	type OpenedPage,
	openPage,
	owner,
	PHONE,
	person,
	SHOTS,
	thingsStore,
	type Viewport,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { updateCard } from "../board/changes.ts";
import { type CanvasId, CanvasKind, CanvasView, type CardChange, MAX_CARDS, MAX_CHANGES } from "../contract.ts";
import { stagePlugin } from "./stage.ts";

const viewportSelector = "[data-canvas-viewport]";
const note = "Morning light\nChoose warm colors for the opening shot.";
const noteSelector = '[data-stage-item-id][data-kind="note"]';
const hasNote = `document.querySelector('[data-kind="note"]')?.textContent === ${JSON.stringify(note)}`;

/** Drop a JPEG on desktop. Supply a WebP through the phone file picker. */
async function addImage(browser: Browser, phone: boolean): Promise<void> {
	await browser.evaluate(`(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 240;
    canvas.height = 144;
    const ctx = canvas.getContext('2d');
    ['#363a65', '#8e719d', '#db8691', '#f7be82', '#f9e3be'].forEach((color, i) => {
      ctx.fillStyle = color;
      ctx.fillRect(i * 48, 0, 48, 144);
    });
    const format = ${phone} ? 'webp' : 'jpeg';
    const image = await new Promise(resolve => canvas.toBlob(resolve, 'image/' + format));
    const transfer = new DataTransfer();
    transfer.items.add(new File([image], 'Morning palette.' + format, {type: image.type}));
    if (${phone}) {
      const input = document.querySelector('[data-creative-canvas] input[type="file"]');
      input.addEventListener('click', event => {
        event.preventDefault();
        input.files = transfer.files;
        input.dispatchEvent(new Event('change', {bubbles: true}));
      }, {once: true});
    } else {
      const target = document.querySelector('[data-canvas-viewport]');
      const box = target.getBoundingClientRect();
      target.dispatchEvent(new DragEvent('drop', {
        bubbles: true, cancelable: true, dataTransfer: transfer,
        clientX: box.x + box.width / 2, clientY: box.y + box.height / 2
      }));
    }
  })()`);
	if (phone) {
		await browser.click('[data-creative-canvas] button[aria-label="Add image"]');
	}
	await browser.wait(`document.querySelector('[data-kind="image"] img')?.naturalWidth === 240`);
}

async function draw(browser: Browser, touch: boolean): Promise<void> {
	await browser.click('[data-creative-canvas] button[aria-label="Draw"]');
	await browser.wait(`document.querySelector('[data-canvas-viewport]')?.dataset.tool === 'ink'`);
	const box = await browser.box(viewportSelector);
	for (let step = 0; step <= 16; step++) {
		const progress = step / 16;
		const point = {
			x: box.x + box.width * (0.34 + progress * 0.32),
			y: box.y + box.height * 0.72 + Math.sin(progress * Math.PI * 2) * 18,
		};
		if (touch) {
			await browser.call("Input.dispatchTouchEvent", {
				type: step ? "touchMove" : "touchStart",
				touchPoints: [point],
			});
		} else {
			await browser.call("Input.dispatchMouseEvent", {
				type: step ? "mouseMoved" : "mousePressed",
				...point,
				button: "left",
				buttons: 1,
			});
		}
	}
	if (touch) {
		await browser.call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
	} else {
		await browser.call("Input.dispatchMouseEvent", {
			type: "mouseReleased",
			x: box.x + box.width * 0.66,
			y: box.y + box.height * 0.72,
			button: "left",
		});
	}
	await browser.wait(`document.querySelector('[data-stage-item-id][data-kind="ink"] path.nt-stage-stroke-path')`);
}

async function expectNoteFocus(browser: Browser) {
	await browser.wait(`!document.querySelector('[data-canvas-reader], [data-canvas-composer]')`);
	// Check after Pi has restored focus when unmounting the mobile drawer.
	const focused = await browser.evaluate<boolean>(`new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() =>
      resolve(document.activeElement?.matches('${noteSelector}'))
    ))
  )`);
	assert.ok(focused, "The board should resume keyboard navigation on the opened note.");
}

async function withCanvas(
	viewport: Viewport,
	exercise: (page: OpenedPage, workspace: WorkspaceId, thing: CanvasId) => Promise<void>,
): Promise<void> {
	const staged = await stagePlugin();
	try {
		const page = await openPage({ plugins: [staged.dir], as: owner, viewport }, context);
		const { browser, server } = page;
		try {
			assert.equal(server.errors.length, 0);
			const { pi: workspace } = await thingsStore(server.host, context);
			const { thing } = await server.host.root(
				async (ctx) =>
					makeThing(
						await ctx.get(Things, {}),
						CanvasKind,
						{
							workspace,
							name: "Field notes",
							input: {},
							by: { kind: "person", person: page.as.person },
						},
						ctx,
					),
				context,
			);
			await page.open(`/w/${workspace}/t/${thing}?view=${CanvasView}`);
			await browser.click('[data-creative-canvas] button[aria-label="Add note"]');
			await browser.wait(`document.querySelector('[data-canvas-composer] textarea')`);
			const composerTheme = await browser.evaluate<{
				border: string;
				swatches: string[];
			}>(`(() => {
        const form = document.querySelector('[data-canvas-composer]');
        const swatches = [...form.querySelectorAll('button[data-color]')].map(
          (el) => getComputedStyle(el).backgroundColor,
        );
        return { border: getComputedStyle(form).borderBlockStartColor, swatches };
      })()`);
			assert.notEqual(
				composerTheme.border,
				"rgba(0, 0, 0, 0)",
				"The composer accent border must resolve in a portaled sheet.",
			);
			assert.equal(composerTheme.swatches.length, 6);
			assert.ok(new Set(composerTheme.swatches).size >= 5, "Palette swatches should resolve distinct theme tints.");
			for (const swatch of composerTheme.swatches) {
				assert.notEqual(swatch, "rgba(0, 0, 0, 0)", "Each color swatch must resolve in a portaled sheet.");
			}
			await browser.type("[data-canvas-composer] textarea", note);
			await browser.click('[data-canvas-composer] button[type="submit"]');
			await browser.wait(hasNote);
			await expectNoteFocus(browser);
			await exercise(page, workspace, thing);
			await browser.leave();
			assert.equal(browser.errors.length, 0);
			assert.equal(server.errors.length, 0);
		} finally {
			await page.close(context);
		}
	} finally {
		await staged.cleanup();
	}
}
for (const viewport of [DESKTOP, PHONE]) {
	const device = viewport.phone ? "phone" : "desktop";
	it(`persists a note, image and drawing in a real Pi page (${device})`, { skip: BROWSER_SKIP }, async () => {
		await withCanvas(viewport, async (page, workspace, thing) => {
			const { browser, server } = page;
			await addImage(browser, viewport.phone);
			await draw(browser, viewport.phone);
			await browser.click('[data-creative-canvas] button[aria-label="Undo"]');
			await browser.wait(`!document.querySelector('[data-stage-item-id][data-kind="ink"]')`);
			await browser.click('[data-creative-canvas] button[aria-label="Redo"]');
			await browser.wait(`document.querySelector('[data-stage-item-id][data-kind="ink"]')`);
			await browser.reload();
			await browser.click('[data-creative-canvas] button[aria-label="Fit to view"]');
			await browser.wait(hasNote);
			await browser.wait(`document.querySelector('[data-kind="image"] img')?.naturalWidth === 240`);
			await browser.wait(
				`(document.querySelector('[data-kind="ink"] path.nt-stage-stroke-path')?.getAttribute('d')?.split('L').length ?? 0) > 2`,
			);
			await server.host.root(
				async (ctx) => {
					const held = await ctx.get(CanvasKind.contract, { workspace, thing });
					try {
						const { rows } = await until(
							held.cards!,
							({ rows }) => rows.length === 3,
							within("persisted cards", ctx),
						);
						assert.deepEqual(
							rows.map((card) => card.body.kind),
							["note", "image", "ink"],
						);
					} finally {
						held.release();
					}
				},
				context,
				{ principal: page.as },
			);
			await browser.screenshot(join(SHOTS, `nodetool-canvas-${device}.png`));
			const stageStyles = await browser.evaluate<{
				isolation: string;
				touchAction: string;
				backgroundImage: string;
				noteBackground: string;
				noteBorderStyle: string;
				noteBorderColor: string;
				inkTilePointerEvents: string;
				inkPathPointerEvents: string;
			}>(`(() => {
				const root = document.querySelector('.nt-stage-root');
				const vp = document.querySelector('.nt-stage-viewport');
				const noteTile = document.querySelector('[data-kind="note"]');
				const inkTile = document.querySelector('[data-kind="ink"]');
				const inkPath = inkTile?.querySelector('.nt-stage-stroke-path');
				const noteStyle = getComputedStyle(noteTile);
				return {
					isolation: getComputedStyle(root).isolation,
					touchAction: getComputedStyle(vp).touchAction,
					backgroundImage: getComputedStyle(vp).backgroundImage,
					noteBackground: noteStyle.backgroundColor,
					noteBorderStyle: noteStyle.borderTopStyle,
					noteBorderColor: noteStyle.borderTopColor,
					inkTilePointerEvents: getComputedStyle(inkTile).pointerEvents,
					inkPathPointerEvents: getComputedStyle(inkPath).pointerEvents.toLowerCase(),
				};
			})()`);
			assert.equal(stageStyles.isolation, "isolate", "Bundled stage.css must isolate .nt-stage-root.");
			assert.equal(stageStyles.touchAction, "none", "Bundled stage.css must disable default touch-action.");
			assert.ok(
				stageStyles.backgroundImage.includes("radial-gradient"),
				"Bundled stage.css must style the dot grid background.",
			);
			assert.notEqual(
				stageStyles.noteBackground,
				"rgba(0, 0, 0, 0)",
				"The note must have a visible background in the host theme.",
			);
			assert.equal(stageStyles.noteBorderStyle, "solid", "Bundled stage.css must render the note accent border.");
			assert.notEqual(
				stageStyles.noteBorderColor,
				"rgba(0, 0, 0, 0)",
				"The note accent border must resolve --nt-canvas-tint.",
			);
			assert.equal(stageStyles.inkTilePointerEvents, "none", "Ink tile wrapper must pass pointer events through.");
			assert.equal(
				stageStyles.inkPathPointerEvents,
				"visiblestroke",
				"Ink stroke path must hit-test visibleStroke.",
			);
		});
	});
}

it("pinches the phone canvas without zooming the page", { skip: BROWSER_SKIP }, async () => {
	await withCanvas(PHONE, async ({ browser }) => {
		const box = await browser.box(viewportSelector);
		const initial = await browser.box(noteSelector);
		for (const spread of [36, 44, 52, 60, 68]) {
			await browser.call("Input.dispatchTouchEvent", {
				type: spread === 36 ? "touchStart" : "touchMove",
				touchPoints: [-1, 1].map((side, id) => ({
					id,
					x: box.x + box.width / 2 + side * spread,
					y: box.y + box.height / 2,
				})),
			});
		}
		await browser.call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
		await browser.wait(
			`document.querySelector('${noteSelector}').getBoundingClientRect().width > ${initial.width * 1.5}`,
		);
		assert.equal(await browser.evaluate("window.visualViewport.scale"), 1);
	});
});

it(
	"transfers implicit touch capture from a card descendant to the viewport and commits the drag (ASTRA-3)",
	{ skip: BROWSER_SKIP },
	async () => {
		await withCanvas(PHONE, async (page, workspace, thing) => {
			const { browser, server } = page;
			await server.host.root(
				async (ctx) => {
					const held = await ctx.get(CanvasKind.contract, { workspace, thing });
					try {
						const { rows: initialRows } = await until(
							held.cards!,
							({ rows }) => rows.length === 1,
							within("initial card", ctx),
						);
						const original = initialRows[0];
						// Confirm the touch starts on a descendant inside the card tile (not the viewport)
						// so real Chromium grants implicit touch capture to that descendant and transfers
						// it to the viewport once movement crosses the touch drag threshold.
						const descendantSelector = `${noteSelector} .nt-stage-card-text`;
						await browser.wait(`document.querySelector('${descendantSelector}')`);
						const textBox = await browser.box(descendantSelector);
						const startX = textBox.x + textBox.width / 2;
						const startY = textBox.y + textBox.height / 2;
						const hitIsDescendant = await browser.evaluate<boolean>(`(() => {
							const hit = document.elementFromPoint(${startX}, ${startY});
							const tile = document.querySelector('${noteSelector}');
							const vp = document.querySelector('${viewportSelector}');
							return Boolean(hit && tile && vp && hit !== vp && tile.contains(hit));
						})()`);
						assert.ok(hitIsDescendant, "Touch start point must hit a card descendant inside the tile.");

						const startTransform = await browser.evaluate<string>(
							`document.querySelector('${noteSelector}')?.style.transform ?? ''`,
						);
						await browser.call("Input.dispatchTouchEvent", {
							type: "touchStart",
							touchPoints: [{ id: 0, x: startX, y: startY }],
						});
						for (let step = 1; step <= 6; step++) {
							await browser.call("Input.dispatchTouchEvent", {
								type: "touchMove",
								touchPoints: [{ id: 0, x: startX + step * 10, y: startY + step * 5 }],
							});
						}
						// Mid-drag before touchEnd: preview transform must have moved (not cancelled by capture transfer).
						await browser.wait(
							`document.querySelector('${noteSelector}')?.style.transform !== ${JSON.stringify(startTransform)}`,
						);
						await browser.call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });

						const { rows: movedRows } = await until(
							held.cards!,
							({ rows }) => rows[0]?.version > original.version,
							within("touch drag commit", ctx),
						);
						const moved = movedRows[0];
						assert.ok(
							moved.x > original.x + 20,
							`Expected card x to increase after touch drag: ${original.x} -> ${moved.x}`,
						);
						assert.ok(
							moved.y > original.y + 10,
							`Expected card y to increase after touch drag: ${original.y} -> ${moved.y}`,
						);
					} finally {
						held.release();
					}
				},
				context,
				{ principal: page.as },
			);
		});
	},
);

it("commits mouse moves, resizing, double-click editing and keyboard nudges", { skip: BROWSER_SKIP }, async () => {
	await withCanvas(DESKTOP, async (page, workspace, thing) => {
		const { browser, server } = page;
		await server.host.root(
			async (ctx) => {
				const held = await ctx.get(CanvasKind.contract, { workspace, thing });
				try {
					async function after(version: number, operation: string) {
						const { rows } = await until(
							held.cards!,
							({ rows }) => rows[0]?.version > version,
							within(operation, ctx),
						);
						assert.equal(rows.length, 1);
						const card = rows[0];
						const expectedText = "text" in card.body ? card.body.text : "";
						await browser.wait(
							`(() => {
								const root = document.querySelector('[data-creative-canvas][aria-busy="false"]');
								const tile = root?.querySelector('${noteSelector}');
								return Boolean(
									tile &&
									!document.querySelector('[data-canvas-composer]') &&
									tile.style.transform === ${JSON.stringify(`translate(${card.x}px, ${card.y}px)`)} &&
									tile.style.width === ${JSON.stringify(`${card.width}px`)} &&
									tile.style.height === ${JSON.stringify(`${card.height}px`)} &&
									tile.textContent === ${JSON.stringify(expectedText)}
								);
							})()`,
						);
						return rows[0];
					}
					const original = await after(0, "creation");
					const box = await browser.box(noteSelector);
					await browser.drag(noteSelector, box.x + box.width / 2 + 72, box.y + box.height / 2 - 36);
					const moved = await after(original.version, "move");
					assert.deepEqual([moved.x, moved.y], [original.x + 72, original.y - 36]);
					const handle = `${noteSelector} [data-resize]`;
					await browser.wait(`document.querySelector('${handle}')`);
					const grip = await browser.box(handle);
					await browser.drag(handle, grip.x + grip.width / 2 + 48, grip.y + grip.height / 2 + 24);
					const resized = await after(moved.version, "resize");
					assert.deepEqual([resized.width, resized.height], [moved.width + 48, moved.height + 24]);

					const result = await browser.box(noteSelector);
					const point = { x: result.x + result.width / 2, y: result.y + result.height / 2, button: "left" };
					for (const clickCount of [1, 2]) {
						await browser.call("Input.dispatchMouseEvent", {
							type: "mousePressed",
							buttons: 1,
							clickCount,
							...point,
						});
						await browser.call("Input.dispatchMouseEvent", {
							type: "mouseReleased",
							buttons: 0,
							clickCount,
							...point,
						});
					}
					await browser.wait(`document.activeElement?.matches('[data-canvas-composer] textarea')`);
					await browser.call("Input.insertText", { text: "Evening light" });
					await browser.click('[data-canvas-composer] button[type="submit"]');
					const edited = await after(resized.version, "editing");
					assert.deepEqual(edited.body, { kind: "note", text: "Evening light" });

					// Saving should return focus to the card for a keyboard nudge without a click.
					await expectNoteFocus(browser);
					for (const type of ["keyDown", "keyUp"]) {
						await browser.call("Input.dispatchKeyEvent", {
							type,
							key: "ArrowRight",
							code: "ArrowRight",
							modifiers: 8,
							windowsVirtualKeyCode: 39,
						});
					}
					const nudged = await after(edited.version, "keyboard nudge");
					assert.equal(nudged.x, edited.x + 10);
					assert.equal(nudged.id, original.id);
				} finally {
					held.release();
				}
			},
			context,
			{ principal: page.as },
		);
	});
});

it("reads the last paragraph of a long note by touch in a viewer account", { skip: BROWSER_SKIP }, async () => {
	const staged = await stagePlugin();
	try {
		const page = await openPage(
			{
				plugins: [staged.dir],
				as: async (server, ctx) => {
					const { pi } = await thingsStore(server.host, ctx);
					return person(server, { name: "Viewer", role: "viewer", in: [pi] }, ctx);
				},
				viewport: PHONE,
			},
			context,
		);
		try {
			const { server, browser } = page;
			const { pi: workspace } = await thingsStore(server.host, context);
			const author = await owner(server, context);
			const { thing } = await server.host.root(
				async (ctx) =>
					makeThing(
						await ctx.get(Things, {}),
						CanvasKind,
						{
							workspace,
							name: "Sketchbook",
							input: {},
							by: { kind: "person", person: author.person },
						},
						ctx,
					),
				context,
			);
			const text = `Opening paragraph\n\n${"A paragraph below the fold.\n".repeat(90)}Final paragraph.`;
			await server.host.root(
				async (ctx) => {
					const board = await ctx.get(CanvasKind.contract, { workspace, thing });
					try {
						await board.apply!(
							{
								changes: [
									{
										id: "note",
										expectedVersion: 0,
										card: {
											x: 40,
											y: 20,
											width: 220,
											height: 148,
											color: "yellow",
											body: { kind: "note", text },
										},
									},
								],
							},
							ctx,
						);
					} finally {
						board.release();
					}
				},
				context,
				{ principal: author },
			);

			await page.open(`/w/${workspace}/t/${thing}?view=${CanvasView}`);
			await browser.wait(`document.querySelector('${noteSelector}')`);
			const box = await browser.box(noteSelector);
			await browser.call("Input.dispatchTouchEvent", {
				type: "touchStart",
				touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
			});
			await browser.call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
			await browser.wait(`document.querySelector('[data-canvas-reader]')?.textContent === ${JSON.stringify(text)}`);
			const visible = await browser.evaluate<boolean>(`(() => {
        const reader = document.querySelector('[data-canvas-reader]');
        reader.scrollIntoView({block:'end',behavior:'instant'});
        const last = document.createRange();
        last.setStart(reader.firstChild,reader.firstChild.length - 4);
        last.setEnd(reader.firstChild,reader.firstChild.length);
        const {top, bottom, left, right} = last.getBoundingClientRect();
        return top > 0 && bottom <= window.innerHeight && left >= 0 && right <= window.innerWidth &&
          !document.querySelector('[data-canvas-composer], [data-creative-canvas] button[aria-label="Add note"]');
      })()`);
			assert.ok(visible, "The reader must scroll to the end and expose no editing actions.");

			await browser.evaluate("history.back()");
			await expectNoteFocus(browser);
			await browser.leave();
			assert.deepEqual(browser.errors, []);
			assert.deepEqual(server.errors, []);
		} finally {
			await page.close(context);
		}
	} finally {
		await staged.cleanup();
	}
});

it("restores a camera change across an immediate reload", { skip: BROWSER_SKIP }, async () => {
	await withCanvas(DESKTOP, async ({ browser }) => {
		await browser.click('[data-creative-canvas] button[aria-label="Zoom in"]');
		const readZoom = `document.querySelector('[data-creative-canvas] button[aria-label="Reset zoom"]')?.textContent`;
		await browser.wait(`${readZoom} === "125%"`);
		const placed = await browser.box(noteSelector);
		await browser.reload();
		await browser.wait(hasNote);
		await browser.wait(`${readZoom} === "125%"`);
		assert.deepEqual(await browser.box(noteSelector), placed);
	});
});

async function fillBoard({ server, as }: OpenedPage, workspace: WorkspaceId, thing: CanvasId): Promise<void> {
	await server.host.root(
		async (ctx) => {
			const held = await ctx.get(CanvasKind.contract, { workspace, thing });
			try {
				for (let start = 1; start < MAX_CARDS; start += MAX_CHANGES) {
					const changes = Array.from({ length: Math.min(MAX_CHANGES, MAX_CARDS - start) }, (_, i): CardChange => {
						const n = start + i;
						return {
							id: `tile-${n}`,
							expectedVersion: 0,
							card: {
								x: 2000 + (n % 32) * 240,
								y: Math.floor(n / 32) * 240,
								width: 192,
								height: 148,
								color: "blue",
								body: { kind: "note", text: `Note ${n}` },
							},
						};
					});
					await held.apply!({ changes }, ctx);
				}
				// Change the visible card last so its appearance confirms that the
				// remote inserts have arrived in this view.
				const { rows } = await until(
					held.cards!,
					({ rows }) => rows.length === MAX_CARDS,
					within("populate board", ctx),
				);
				const change = updateCard(rows[0], { body: { kind: "note", text: "First card" } });
				await held.apply!({ changes: [change] }, ctx);
			} finally {
				held.release();
			}
		},
		context,
		{ principal: as },
	);
}

it(
	"keeps offscreen cards out of the page and reaches them by keyboard on a full board",
	{ skip: BROWSER_SKIP },
	async () => {
		await withCanvas(DESKTOP, async (page, workspace, thing) => {
			const { browser } = page;
			await fillBoard(page, workspace, thing);
			await browser.wait(`document.querySelector('${noteSelector}')?.textContent === "First card"`);
			const count = "document.querySelectorAll('[data-stage-item-id]').length";
			assert.equal(await browser.evaluate(count), 1);
			await browser.click(noteSelector);
			for (const [key, code, text] of [
				["End", 35, `Note ${MAX_CARDS - 1}`],
				["Home", 36, "First card"],
			] as const) {
				for (const type of ["keyDown", "keyUp"]) {
					await browser.call("Input.dispatchKeyEvent", {
						type,
						key,
						code: key,
						windowsVirtualKeyCode: code,
						nativeVirtualKeyCode: code,
					});
				}
				await browser.wait(`document.activeElement?.textContent===${JSON.stringify(text)}`);
				const focused = await browser.box("[data-stage-item-id]:focus");
				const bounds = await browser.box(viewportSelector);
				assert.ok(focused.x >= bounds.x && focused.x + focused.width <= bounds.x + bounds.width);
				assert.ok(focused.y >= bounds.y && focused.y + focused.height <= bounds.y + bounds.height);
			}
			await browser.click('[data-creative-canvas] button[aria-label="Fit to view"]');
			await browser.wait(`${count} === ${MAX_CARDS}`);
		});
	},
);
