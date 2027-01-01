import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import {
	BROWSER_SKIP,
	type Browser,
	DESKTOP,
	openPage,
	owner,
	PHONE,
	person,
	SHOTS,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { TimelineKind, TimelineView } from "../contract.ts";
import { stagePlugin } from "./stage.ts";

const button = (name: string) => `[data-timeline] button[aria-label="${name}"]`;
const ready = (revision: number) =>
	`document.querySelector('[data-timeline][data-revision="${revision}"][aria-busy="false"]')`;

async function tap(browser: Browser, selector: string): Promise<void> {
	await browser.settled(selector);
	const { x, y, width, height } = await browser.box(selector);
	await browser.call("Input.dispatchTouchEvent", {
		type: "touchStart",
		touchPoints: [{ x: x + width / 2, y: y + height / 2 }],
	});
	await browser.call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

async function importImage(browser: Browser, phone: boolean): Promise<void> {
	await browser.evaluate(`(async () => {
		const canvas = document.createElement("canvas");
		canvas.width = 480;
		canvas.height = 270;
		const ctx = canvas.getContext("2d");
		const sky = ctx.createLinearGradient(0, 0, 0, 270);
		sky.addColorStop(0, "#1c3554");
		sky.addColorStop(0.55, "#d88a55");
		sky.addColorStop(1, "#3b2c2a");
		ctx.fillStyle = sky;
		ctx.fillRect(0, 0, 480, 270);
		ctx.fillStyle = "#f4c88c";
		ctx.beginPath();
		ctx.arc(340, 110, 34, 0, Math.PI * 2);
		ctx.fill();
		ctx.fillStyle = "#2b2224";
		ctx.beginPath();
		ctx.moveTo(0, 270);
		ctx.lineTo(140, 170);
		ctx.lineTo(270, 210);
		ctx.lineTo(480, 150);
		ctx.lineTo(480, 270);
		ctx.fill();
		const blob = await new Promise((resolve) => canvas.toBlob(resolve, ${phone ? "'image/webp'" : "'image/png'"}));
		const transfer = new DataTransfer();
		transfer.items.add(new File([blob], "Dunes.${phone ? "webp" : "png"}", { type: blob.type }));
		if (${phone}) {
			const input = document.querySelector('[data-timeline] input[type="file"]');
			input.addEventListener("click", (event) => {
				event.preventDefault();
				input.files = transfer.files;
				input.dispatchEvent(new Event("change", { bubbles: true }));
			}, { once: true });
		} else {
			document.querySelector("[data-timeline]").dispatchEvent(
				new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }),
			);
		}
	})()`);
	if (phone) {
		await tap(browser, button("Import media"));
	}
}

async function importAudio(browser: Browser): Promise<void> {
	await browser.evaluate(`(() => {
		const sampleRate = 8000;
		const samples = sampleRate * 2;
		const buffer = new ArrayBuffer(44 + samples * 2);
		const view = new DataView(buffer);
		const text = (offset, value) => [...value].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
		text(0, "RIFF");
		view.setUint32(4, 36 + samples * 2, true);
		text(8, "WAVE");
		text(12, "fmt ");
		view.setUint32(16, 16, true);
		view.setUint16(20, 1, true);
		view.setUint16(22, 1, true);
		view.setUint32(24, sampleRate, true);
		view.setUint32(28, sampleRate * 2, true);
		view.setUint16(32, 2, true);
		view.setUint16(34, 16, true);
		text(36, "data");
		view.setUint32(40, samples * 2, true);
		for (let i = 0; i < samples; i++) {
			view.setInt16(44 + i * 2, Math.round(Math.sin((i / sampleRate) * 440 * Math.PI * 2) * 8000), true);
		}
		const transfer = new DataTransfer();
		transfer.items.add(new File([buffer], "Wind.wav", { type: "audio/wav" }));
		const input = document.querySelector('[data-timeline] input[type="file"]');
		input.addEventListener("click", (event) => {
			event.preventDefault();
			input.files = transfer.files;
			input.dispatchEvent(new Event("change", { bubbles: true }));
		}, { once: true });
	})()`);
	await browser.click(button("Import media"));
}

async function trimEnd(browser: Browser, selector: string, phone: boolean, dx: number): Promise<void> {
	const box = await browser.box(selector);
	const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
	const end = { x: start.x + dx, y: start.y };
	if (phone) {
		await browser.call("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [start] });
		for (let step = 1; step <= 6; step++) {
			const x = start.x + (dx * step) / 6;
			await browser.call("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: start.y }] });
		}
		await browser.call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
	} else {
		await browser.drag(selector, end.x, end.y);
	}
}

for (const viewport of [DESKTOP, PHONE]) {
	const device = viewport.phone ? "phone" : "desktop";
	it(`imports media, seeks, trims, reloads and exports on ${device}`, { skip: BROWSER_SKIP }, async () => {
		const staged = await stagePlugin();
		try {
			const page = await openPage({ plugins: [staged.dir], as: owner, viewport }, context);
			const { browser, server } = page;
			try {
				const { pi: workspace } = await thingsStore(server.host, context);
				const { thing } = await server.host.root(
					async (ctx) =>
						makeThing(
							await ctx.get(Things, {}),
							TimelineKind,
							{
								workspace,
								name: "Dunes cut",
								input: {},
								by: { kind: "person", person: page.as.person },
							},
							ctx,
						),
					context,
				);
				await browser.colorScheme(viewport.phone ? "dark" : "light");
				await page.open(`/w/${workspace}/t/${thing}?view=${TimelineView}`);
				await browser.wait(ready(0));
				const press = (selector: string) => (viewport.phone ? tap(browser, selector) : browser.click(selector));

				await importImage(browser, viewport.phone);
				await browser.wait(ready(1));
				await browser.wait("document.querySelector('[data-preview] img')?.naturalWidth === 480");

				await importAudio(browser);
				await browser.wait(ready(2));
				await browser.wait("document.querySelector('[data-clip][data-kind=\"audio\"]')");

				await press(button("Add text"));
				const textArea = "[data-clip-editor] textarea";
				await browser.click(textArea);
				await browser.call("Input.insertText", { text: "A day at the dunes" });
				await browser.click('[data-clip-editor] button[type="submit"]');
				await browser.wait(ready(3));
				await browser.wait('document.querySelector("[data-preview]")?.textContent.includes("A day at the dunes")');

				// Seek inside the title clip and trim its trailing edge.
				const beforeDuration = await browser.evaluate<number>(
					"Number(document.querySelector('[data-clip][data-kind=\"text\"]')?.dataset.duration)",
				);
				await trimEnd(browser, '[data-clip][data-kind="text"] [data-edge="end"]', viewport.phone, -45);
				await browser.wait(ready(4));
				const afterDuration = await browser.evaluate<number>(
					"Number(document.querySelector('[data-clip][data-kind=\"text\"]')?.dataset.duration)",
				);
				assert.ok(afterDuration < beforeDuration, `Expected trimmed duration ${afterDuration} < ${beforeDuration}`);

				// Seek via the ruler slider and verify playhead time updates.
				const seekAt = Math.min(800, Math.floor(afterDuration / 2));
				await browser.evaluate(`(() => {
					const input = document.querySelector('[data-timeline] input[aria-label="Playhead"]');
					const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
					setter.call(input, "${seekAt}");
					input.dispatchEvent(new Event("input", { bubbles: true }));
					input.dispatchEvent(new Event("change", { bubbles: true }));
				})()`);
				await browser.wait(`Number(document.querySelector("[data-time]")?.dataset.time) === ${seekAt}`);

				// Undo and redo the trim, then reload to verify durable media and clip timing.
				await press(button("Undo"));
				await browser.wait(ready(5));
				assert.equal(
					await browser.evaluate<number>(
						"Number(document.querySelector('[data-clip][data-kind=\"text\"]')?.dataset.duration)",
					),
					beforeDuration,
				);
				await press(button("Redo"));
				await browser.wait(ready(6));
				await browser.reload();
				await browser.wait(ready(6));
				await browser.wait("document.querySelector('[data-preview] img')?.naturalWidth === 480");
				assert.equal(
					await browser.evaluate<number>(
						"Number(document.querySelector('[data-clip][data-kind=\"text\"]')?.dataset.duration)",
					),
					afterDuration,
				);

				const layout = await browser.evaluate<{
					clipCount: number;
					touchAction: string;
					overflow: boolean;
				}>(`(() => {
					const root = document.querySelector("[data-timeline]");
					const clip = document.querySelector('[data-clip][data-kind="text"]');
					return {
						clipCount: document.querySelectorAll("[data-clip]").length,
						touchAction: getComputedStyle(clip).touchAction,
						overflow: root.scrollWidth > root.clientWidth + 1,
					};
				})()`);
				assert.equal(layout.clipCount, 3);
				assert.equal(layout.touchAction, "none");
				assert.equal(layout.overflow, false);
				await browser.screenshot(join(SHOTS, `nodetool-timeline-${device}.png`));

				// Export sequence JSON and SRT subtitles via real browser downloads.
				const downloadDir = await mkdtemp(join(tmpdir(), "timeline-export-"));
				try {
					await browser.call("Browser.setDownloadBehavior", {
						behavior: "allow",
						browserContextId: browser.context,
						downloadPath: downloadDir,
					});
					await press(button("Export"));
					await browser.wait('document.querySelector("[data-export]")');
					await browser.click("[data-export] button:nth-of-type(1)");
					await browser.click("[data-export] button:nth-of-type(2)");
					const readDownload = async (filename: string) => {
						for (let i = 0; i < 100; i++) {
							const text = await readFile(join(downloadDir, filename), "utf8").catch(() => null);
							if (text) {
								return text;
							}
							await delay(40);
						}
						assert.fail(`Missing downloaded ${filename}`);
					};
					const exported = JSON.parse(await readDownload("Dunes cut.json"));
					assert.equal(exported.document.clips.length, 3);
					const srt = await readDownload("Dunes cut.srt");
					assert.match(srt, /A day at the dunes/);
				} finally {
					await rm(downloadDir, { recursive: true, force: true });
				}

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
}

it("lets a viewer play and export without showing edit controls on desktop", { skip: BROWSER_SKIP }, async () => {
	const staged = await stagePlugin();
	try {
		const page = await openPage(
			{
				plugins: [staged.dir],
				as: (server, ctx) =>
					thingsStore(server.host, ctx).then(({ pi }) =>
						person(server, { name: "Viewer", role: "viewer", in: [pi] }, ctx),
					),
				viewport: DESKTOP,
			},
			context,
		);
		const { browser, server } = page;
		try {
			const { pi: workspace } = await thingsStore(server.host, context);
			const editor = await owner(server, context);
			const { thing } = await server.host.root(
				async (ctx) =>
					makeThing(
						await ctx.get(Things, {}),
						TimelineKind,
						{
							workspace,
							name: "Shared cut",
							input: {},
							by: { kind: "person", person: editor.person },
						},
						ctx,
					),
				context,
			);
			await server.host.root(
				async (ctx) => {
					const ref = await ctx.get(TimelineKind.contract, { workspace, thing });
					try {
						await ref.apply!(
							{
								expectedRevision: 0,
								edits: [
									{
										op: "addText",
										id: "intro",
										trackId: "titles",
										startMs: 0,
										durationMs: 2500,
										text: "Intro",
									},
								],
							},
							ctx,
						);
					} finally {
						ref.release();
					}
				},
				context,
				{ principal: editor },
			);
			await page.open(`/w/${workspace}/t/${thing}?view=${TimelineView}`);
			await browser.wait(ready(1));
			const viewOnly = await browser.evaluate<{ readOnly: boolean; hasAdd: boolean; canExport: boolean }>(`(() => ({
				readOnly: document.querySelector("[data-timeline]")?.textContent.includes("View only") ?? false,
				hasAdd: !!document.querySelector('${button("Add text")}'),
				canExport: !!document.querySelector('${button("Export")}:enabled'),
			}))()`);
			assert.deepEqual(viewOnly, { readOnly: true, hasAdd: false, canExport: true });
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

it("imports and plays media larger than Pi's 1 MiB link payload limit", { skip: BROWSER_SKIP }, async () => {
	const staged = await stagePlugin();
	try {
		const page = await openPage({ plugins: [staged.dir], as: owner, viewport: DESKTOP }, context);
		const { browser, server } = page;
		try {
			const { pi: workspace } = await thingsStore(server.host, context);
			const { thing } = await server.host.root(
				async (ctx) =>
					makeThing(
						await ctx.get(Things, {}),
						TimelineKind,
						{
							workspace,
							name: "Large media",
							input: {},
							by: { kind: "person", person: page.as.person },
						},
						ctx,
					),
				context,
			);
			await page.open(`/w/${workspace}/t/${thing}?view=${TimelineView}`);
			await browser.wait(ready(0));
			// Generate a ~1.6 MiB PCM WAV file (exceeds Chord's 1 MiB WebSocket frame cap) with an empty MIME type to test extension fallback too.
			await browser.evaluate(`(() => {
				const sampleRate = 44100;
				const samples = sampleRate * 19;
				const buffer = new ArrayBuffer(44 + samples * 2);
				const view = new DataView(buffer);
				const text = (offset, value) => [...value].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
				text(0, "RIFF");
				view.setUint32(4, 36 + samples * 2, true);
				text(8, "WAVE");
				text(12, "fmt ");
				view.setUint32(16, 16, true);
				view.setUint16(20, 1, true);
				view.setUint16(22, 1, true);
				view.setUint32(24, sampleRate, true);
				view.setUint32(28, sampleRate * 2, true);
				view.setUint16(32, 2, true);
				view.setUint16(34, 16, true);
				text(36, "data");
				view.setUint32(40, samples * 2, true);
				for (let i = 0; i < samples; i++) {
					view.setInt16(44 + i * 2, Math.round(Math.sin((i / sampleRate) * 330 * Math.PI * 2) * 6000), true);
				}
				const transfer = new DataTransfer();
				transfer.items.add(new File([buffer], "LongAmbience.wav", { type: "" }));
				const input = document.querySelector('[data-timeline] input[type="file"]');
				input.addEventListener("click", (event) => {
					event.preventDefault();
					input.files = transfer.files;
					input.dispatchEvent(new Event("change", { bubbles: true }));
				}, { once: true });
			})()`);
			await browser.click(button("Import media"));
			await browser.wait(ready(1));
			await browser.wait("document.querySelector('[data-clip][data-kind=\"audio\"]')");
			await browser.reload();
			await browser.wait(ready(1));
			await browser.wait("document.querySelector('[data-preview] audio')?.readyState >= 1");
			const alert = await browser.evaluate<string | null>(
				'document.querySelector("[data-timeline] [role=alert]")?.textContent ?? null',
			);
			assert.equal(alert, null);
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
