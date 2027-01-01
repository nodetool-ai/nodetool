import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { makeThing, makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	BROWSER_SKIP,
	type Browser,
	DESKTOP,
	openPage,
	owner,
	PHONE,
	SHOTS,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { SketchKind, SketchView } from "../contract.ts";
import { stagePlugin } from "./stage.ts";

const surface = "[data-sketch-surface]";
const canvas = `document.querySelector('${surface}')`;
const button = (name: string) => `[data-sketch] button[aria-label="${name}"]`;
const ready = (revision: number) =>
	`document.querySelector('[data-sketch][data-revision="${revision}"][aria-busy="false"]') && document.querySelector('${button("Export PNG")}:enabled')`;
const pixel = `[...${canvas}.getContext('2d').getImageData(640,336,1,1).data]`;

async function importReference(browser: Browser, phone: boolean) {
	await browser.evaluate(`(async()=>{
		const canvas=document.createElement("canvas");
		canvas.width=640;
		canvas.height=480;
		const ctx=canvas.getContext("2d");
		const sky=ctx.createLinearGradient(0,0,0,480);
		sky.addColorStop(0,"#93b7d1");
		sky.addColorStop(.63,"#ffe6c3");
		sky.addColorStop(1,"#eba273");
		ctx.fillStyle=sky;
		ctx.fillRect(0,0,640,480);
		ctx.fillStyle="#ffffdf";
		ctx.beginPath();
		ctx.arc(460,213,63,0,2*Math.PI);
		ctx.fill();
		["#bb8280","#776787","#36466b"].forEach((color,i)=>{
			ctx.fillStyle=color;
			ctx.beginPath();
			ctx.moveTo(0,480);
			for (let x=0;x<=640;x+=8) {
				ctx.lineTo(x,290+53*i+55*Math.sin(x/110+i*2)+19*Math.sin(x/36+i*3)+8*Math.cos(x/13+i));
			}
			ctx.lineTo(640,480);
			ctx.fill();
		});
		const image=await new Promise(resolve=>canvas.toBlob(resolve,${phone ? "'image/webp'" : "'image/png'"}));
		const transfer=new DataTransfer();
		transfer.items.add(new File([image],"Blue ridge.${phone ? "webp" : "png"}",{ type:image.type }));
		if (${phone}) {
			const input=document.querySelector('[data-sketch] input[type="file"]');
			input.addEventListener("click",event=>{
				event.preventDefault();
				input.files=transfer.files;
				input.dispatchEvent(new Event('change',{bubbles:true}));
			},{once:true});
		} else {
			${canvas}.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));
		}
	})()`);
	if (phone) {
		await browser.click(button("Import image"));
	}
	await browser.wait(ready(1));
}

async function draw(browser: Browser, touch: boolean, centerX: number, centerY: number, width: number) {
	const box = await browser.box(surface);
	for (let i = 0; i <= 24; i++) {
		const progress = i / 24;
		const point = {
			x: box.x + (centerX + (progress - 0.5) * width) * box.width,
			y: box.y + (centerY - Math.abs(Math.sin(progress * Math.PI * 2)) * width * 0.18) * box.height,
		};
		if (touch) {
			await browser.call("Input.dispatchTouchEvent", { type: i ? "touchMove" : "touchStart", touchPoints: [point] });
		} else {
			await browser.call("Input.dispatchMouseEvent", {
				type: i ? "mouseMoved" : "mousePressed",
				...point,
				button: "left",
				buttons: 1,
			});
			if (i === 24) {
				await browser.call("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left" });
			}
		}
	}
	if (touch) {
		await browser.call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
	}
}

async function exportImage(browser: Browser) {
	const dir = await mkdtemp(join(tmpdir(), "sketch-export-"));
	try {
		await browser.call("Browser.setDownloadBehavior", {
			behavior: "allow",
			browserContextId: browser.context,
			downloadPath: dir,
		});
		const expected = await browser.evaluate<string>(`${canvas}.toDataURL("image/png")`);
		await browser.click(button("Export PNG"));
		for (let i = 0; i < 100; i++) {
			const file = await readFile(join(dir, "sketch.png")).catch(() => null);
			if (file) {
				assert.equal(`data:image/png;base64,${file.toString("base64")}`, expected);
				return;
			}
			await delay(40);
		}
		assert.fail("Missing exported sketch.png");
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

for (const viewport of [DESKTOP, PHONE]) {
	const device = viewport.phone ? "phone" : "desktop";
	it(
		`paints, erases, reopens and exports visible layers in a real Pi page (${device})`,
		{ skip: BROWSER_SKIP },
		async () => {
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
								SketchKind,
								{
									workspace,
									name: "Ridge study",
									input: {},
									by: { kind: "person", person: page.as.person },
								},
								ctx,
							),
						context,
					);
					await browser.colorScheme(viewport.phone ? "dark" : "light");
					await page.open(`/w/${workspace}/t/${thing}?view=${SketchView}`);
					await browser.wait(ready(0));
					await browser.screenshot(join(SHOTS, `nodetool-sketch-${device}-empty.png`));
					await importReference(browser, viewport.phone);
					const original = await browser.evaluate<number[]>(pixel);
					assert.notDeepEqual(original, [255, 255, 255, 255]);
					if (viewport.phone) {
						await browser.click(button("Layers"));
					}
					await browser.click(button("Add layer"));
					await browser.wait(ready(2));
					if (viewport.phone) {
						await browser.click(button("Layers"));
					}
					await draw(browser, viewport.phone, 0.5, 0.35, 0.21);
					await browser.wait(ready(3));
					const painted = await browser.evaluate<number[]>(pixel);
					assert.ok(painted[0] < 100, `Brush pixel was ${painted}`);
					await browser.click(button("Undo"));
					await browser.wait(ready(4));
					assert.deepEqual(await browser.evaluate(pixel), original);
					await browser.click(button("Redo"));
					await browser.wait(ready(5));
					assert.deepEqual(await browser.evaluate(pixel), painted);
					await browser.click(button("Eraser"));
					await draw(browser, viewport.phone, 0.5, 0.35, 0.21);
					await browser.wait(ready(6));
					assert.deepEqual(await browser.evaluate(pixel), original);
					await browser.click(button("Undo"));
					await browser.wait(ready(7));
					await browser.click(button("Brush"));
					await draw(browser, viewport.phone, 0.31, 0.23, 0.13);
					await browser.wait(ready(8));
					await draw(browser, viewport.phone, 0.22, 0.35, 0.095);
					await browser.wait(ready(9));
					await browser.reload();
					await browser.wait(ready(9));
					assert.deepEqual(await browser.evaluate(pixel), painted);
					assert.deepEqual(
						await browser
							.evaluate(`[...${canvas}.getContext('2d').getImageData(10,10,1,1).data]`)
							.then((value) => value !== null),
						true,
					);
					await browser.screenshot(join(SHOTS, `nodetool-sketch-${device}.png`));
					await exportImage(browser);
					await browser.leave();
					assert.deepEqual(browser.errors, []);
					assert.deepEqual(server.errors, []);
				} finally {
					await page.close(context);
				}
			} finally {
				await staged.cleanup();
			}
		},
	);
}

it("sizes the drawing canvas inside a desktop session pane and paints a stroke", { skip: BROWSER_SKIP }, async () => {
	const staged = await stagePlugin();
	try {
		const page = await openPage({ plugins: [staged.dir], as: owner, viewport: DESKTOP }, context);
		const { browser, server } = page;
		try {
			const { pi: root } = await thingsStore(server.host, context);
			const { workspace: session } = await server.host.root(
				async (ctx) =>
					makeWorkspace(
						await ctx.get(Things, {}),
						SessionWorkspace,
						{
							workspace: root,
							name: "Sketch pane check",
							input: { shared: true, model: null, location: null },
							by: { kind: "person", person: page.as.person },
						},
						ctx,
					),
				context,
			);
			await server.host.root(
				async (ctx) =>
					makeThing(
						await ctx.get(Things, {}),
						SketchKind,
						{
							workspace: session,
							name: "Pane sketch",
							input: {},
							by: { kind: "person", person: page.as.person },
						},
						ctx,
					),
				context,
			);
			await page.open(`/at/w/${session}?from=pi.coding.app`);
			await browser.wait(
				`[...document.querySelectorAll('button')].some(b => (b.getAttribute('aria-label') || '').startsWith('Add a view'))`,
			);
			await browser.evaluate(
				`[...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || '').startsWith('Add a view'))?.click()`,
			);
			await browser.wait(
				`[...document.querySelectorAll('[role="menuitem"], button, a')].some(i => i.textContent?.trim() === 'Pane sketch')`,
			);
			await browser.evaluate(
				`[...document.querySelectorAll('[role="menuitem"], button, a')].find(i => i.textContent?.trim() === 'Pane sketch')?.click()`,
			);
			await browser.wait(ready(0));
			const box = await browser.box(surface);
			assert.ok(box.width >= 150, `Expected non-collapsed canvas width, got ${box.width}`);
			assert.ok(box.height >= 100, `Expected non-collapsed canvas height, got ${box.height}`);
			await draw(browser, false, 0.5, 0.5, 0.3);
			await browser.wait(ready(1));
			assert.deepEqual(browser.errors, []);
			assert.deepEqual(server.errors, []);
		} finally {
			await page.close(context);
		}
	} finally {
		await staged.cleanup();
	}
});
