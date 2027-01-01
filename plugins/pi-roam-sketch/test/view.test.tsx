import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context, type EpochMs, invalid, ordered } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import {
	type PageStandIns,
	pageStandIns,
	standIn,
	standInRows,
	standInValue,
} from "@earendil-works/pi-roam/v1/testing/page";
import { PageView, usePageView } from "@earendil-works/pi-roam/v1/web";
import { fireEvent, waitFor } from "@testing-library/dom";
import { type Change, type Draw, type Paper, SketchKind, SketchView, Stroke } from "../contract.ts";
import { messages } from "../messages.ts";
import sketchWeb from "../web.tsx";

const OFFLINE_CONNECT = {
	configured: false,
	online: false,
	connectionId: null,
	serverVersion: null,
	minVersion: "0.0.0",
	versionTooOld: false,
	paidRunsEnabled: false,
	dailyBudgetUsd: null,
	spentTodayUsd: 0,
	reservedTodayUsd: 0,
	budgetRemainingUsd: null,
	autoApproveCapUsd: null,
	lastCheckedAt: null,
	lastError: null,
};

const pi = ids.workspace("pi");
const sketch = ids.thing("s1", SketchKind);
function Page() {
	return <PageView current page={usePageView()} />;
}

let page: PageStandIns;
let drawn: Draw[];
let changes: Change[];
let rejectDraw: boolean;
let latestPaper: Paper;
let latestStrokes: Stroke[];
let nextLayerId: number;
beforeEach(async () => {
	drawn = [];
	changes = [];
	rejectDraw = false;
	nextLayerId = 1;
	latestPaper = {
		revision: 0,
		layers: [{ id: 0, name: "Layer 1", visible: true, opacity: 100, image: false, strokes: 0 }],
	};
	latestStrokes = [];
	const paper = standInValue<Paper>(latestPaper);
	const strokes = standInRows("strokes", ordered(Stroke, { key: ["id"] }), latestStrokes);
	const undo = standInValue<boolean>(false);
	const redo = standInValue<boolean>(false);
	const setPaper = (next: Paper) => {
		latestPaper = next;
		paper.set(next);
	};
	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Home",
				things: [{ thing: sketch, kind: SketchKind.name, name: "Study", ticks: ["read", "edit"] }],
			},
			serve: [
				strokes,
				standIn(SketchKind, ({ self }) => ({
					paper: () => paper.watch(self),
					strokes: () => strokes.list(self, "strokes").value,
					canUndo: () => undo.watch(self),
					canRedo: () => redo.watch(self),
					readPage: async () => ({ paper: latestPaper, strokes: latestStrokes }),
					readImage: async () => ({ src: "data:image/png;base64,AAAA" }),
					draw: async (stroke) => {
						drawn.push(stroke);
						if (rejectDraw) {
							throw invalid("args", "draw", { message: messages.message("changed") });
						}
						latestStrokes = [...latestStrokes, { ...stroke, order: latestStrokes.length + 1 }];
						strokes.set(latestStrokes);
						setPaper({
							revision: latestPaper.revision + 1,
							layers: latestPaper.layers.map((layer) =>
								layer.id === stroke.layer ? { ...layer, strokes: layer.strokes + 1 } : layer,
							),
						});
						undo.set(true);
						redo.set(false);
						return latestPaper;
					},
					apply: async ({ expectedRevision, change }) => {
						assert.equal(expectedRevision, latestPaper.revision);
						changes.push(change);
						let layers = [...latestPaper.layers];
						if (change.op === "add") {
							const id = nextLayerId++;
							layers.push({ id, name: change.name, visible: true, opacity: 100, image: false, strokes: 0 });
						} else if (change.op === "rename") {
							layers = layers.map((layer) =>
								layer.id === change.layer ? { ...layer, name: change.name } : layer,
							);
						} else if (change.op === "visibility") {
							layers = layers.map((layer) =>
								layer.id === change.layer ? { ...layer, visible: change.visible } : layer,
							);
						} else if (change.op === "opacity") {
							layers = layers.map((layer) =>
								layer.id === change.layer ? { ...layer, opacity: change.opacity } : layer,
							);
						} else if (change.op === "move") {
							const index = layers.findIndex((layer) => layer.id === change.layer);
							const swap = change.direction === "up" ? index + 1 : index - 1;
							if (index >= 0 && swap >= 0 && swap < layers.length) {
								[layers[index], layers[swap]] = [layers[swap], layers[index]];
							}
						} else if (change.op === "remove") {
							layers = layers.filter((layer) => layer.id !== change.layer);
							if (!layers.length) {
								layers = [
									{
										id: nextLayerId++,
										name: "Layer 1",
										visible: true,
										opacity: 100,
										image: false,
										strokes: 0,
									},
								];
							}
						}
						setPaper({ revision: latestPaper.revision + 1, layers });
						undo.set(true);
						redo.set(false);
						return latestPaper;
					},
					importImage: async () => assert.fail("unexpected image import"),
					undo: async ({ expectedRevision }) => {
						assert.equal(expectedRevision, latestPaper.revision);
						undo.set(false);
						redo.set(true);
						setPaper({ ...latestPaper, revision: latestPaper.revision + 1 });
						return latestPaper;
					},
					redo: async ({ expectedRevision }) => {
						assert.equal(expectedRevision, latestPaper.revision);
						redo.set(false);
						undo.set(true);
						setPaper({ ...latestPaper, revision: latestPaper.revision + 1 });
						return latestPaper;
					},
					connectStatus: async () => OFFLINE_CONNECT,
					issueUploadUrl: async () => ({
						url: "/x/nodetool.connect/upload/pi/s1",
						expiresAt: (Date.now() + 60_000) as EpochMs,
					}),
					listModels: async () => ({ models: [] }),
					estimateCost: async () => ({
						estimatedUsd: 0.05,
						unitPriceUsd: 0.05,
						billingUnit: "image",
						currency: "USD",
						priceSource: "catalog",
						breakdown: null,
						assumptions: [],
						warnings: [],
						declinedReason: null,
					}),
					generateLayer: async () => ({
						requestId: null,
						autoApproved: true,
						estimatedUsd: 0.05,
					}),
					listRuns: async () => ({ runs: [] }),
				})),
			],
			builtIns: ["things", "transcript", "mentions", "preferences"],
			facets: [{ name: "nodetool.sketch", facet: sketchWeb }],
			address: `/w/${pi}/t/${sketch}?view=${SketchView}`,
		},
		context,
	);
	page.render(<Page />);
	await page.screen.findByRole("button", { name: "Brush" });
});

afterEach(async () => {
	if (page) {
		await page.close(context);
	}
});

async function click(name: string) {
	const button = await page.screen.findByRole("button", { name });
	await waitFor(() => assert.ok(!button.hasAttribute("disabled")));
	await page.user.click(button);
}

it("switches tools and hotkeys, draws by keyboard, retries failed strokes and steps history", async () => {
	const root = document.querySelector("[data-sketch]");
	assert.ok(root);
	await click("Eraser");
	assert.equal(root.getAttribute("data-tool"), "eraser");
	// Picking a color while on Eraser switches back to Brush.
	await click("Blue");
	assert.equal(root.getAttribute("data-tool"), "brush");

	fireEvent.keyDown(root, { key: "p" });
	await waitFor(() => assert.equal(root.getAttribute("data-tool"), "pencil"));
	fireEvent.keyDown(root, { key: "]" });
	await waitFor(() => assert.equal(page.screen.getByRole<HTMLInputElement>("slider", { name: "Size" }).value, "5"));

	// Draw a dot with Space, then fail and retry a line stroke.
	const surface = document.querySelector<HTMLCanvasElement>("[data-sketch-surface]");
	assert.ok(surface);
	fireEvent.keyDown(surface, { key: " " });
	await waitFor(() => assert.equal(drawn.length, 1));
	assert.equal(drawn[0].ink.tool, "pencil");

	rejectDraw = true;
	fireEvent.keyDown(surface, { key: "Enter" });
	fireEvent.keyDown(surface, { key: "ArrowRight", shiftKey: true });
	fireEvent.keyDown(surface, { key: "Enter" });
	await page.screen.findByText(/A stroke could not save/);
	rejectDraw = false;
	await click("Try again");
	await waitFor(() => assert.equal(latestStrokes.length, 2));

	await click("Undo");
	await waitFor(() => assert.ok(!page.screen.getByRole("button", { name: "Redo" }).hasAttribute("disabled")));
	await click("Redo");
	assert.deepEqual(page.errors, []);
});

it("manages layers: adds, renames, hides with recovery prompt, reorders and deletes", async () => {
	await click("Add layer");
	await page.screen.findByRole("button", { name: "Layer 2" });
	await click("Rename layer");
	const input = await page.screen.findByRole<HTMLInputElement>("textbox", { name: "Layer name" });
	await page.user.clear(input);
	await page.user.type(input, "Lineart");
	await click("Save");
	await page.screen.findByRole("button", { name: "Lineart" });

	await click("Hide Lineart");
	await page.screen.findByText(/Show this layer or select a visible one/);
	const [showButton] = await page.screen.findAllByRole("button", { name: "Show Lineart" });
	await page.user.click(showButton);
	await waitFor(() => assert.ok(page.screen.queryByText(/Show this layer/) === null));

	await click("Move layer down");
	assert.equal(latestPaper.layers[0].name, "Lineart");
	await click("Delete layer");
	await waitFor(() => assert.ok(page.screen.queryByRole("button", { name: "Lineart" }) === null));
	assert.deepEqual(page.errors, []);
});

it("enters read-only mode on viewer downgrade and hides the sketch when read access ends", async () => {
	page.behavior.setTicks(sketch, ["read"]);
	await page.screen.findAllByText("View only");
	assert.ok(page.screen.queryByRole("button", { name: "Brush" }) === null);
	assert.ok(page.screen.queryByRole("button", { name: "Add layer" }) === null);
	assert.ok(page.screen.getByRole("button", { name: "Export PNG" }));
	page.behavior.setTicks(sketch, []);
	await waitFor(() => assert.ok(document.querySelector("[data-sketch]") === null));
	assert.equal(changes.length, 0);
	assert.deepEqual(page.errors, []);
});
