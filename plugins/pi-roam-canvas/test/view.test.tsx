import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context, invalid, ordered } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import {
	type PageStandIns,
	pageStandIns,
	standIn,
	standInRows,
	standInValue,
} from "@earendil-works/pi-roam/v1/testing/page";
import { PageView, usePageView } from "@earendil-works/pi-roam/v1/web";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { type Camera, newCard } from "../board/geometry.ts";
import { CanvasKind, CanvasView, Card, type CardChange } from "../contract.ts";
import { messages } from "../messages.ts";
import { useViewport } from "../view/useViewport.ts";
import boardWeb from "../web.tsx";

const pi = ids.workspace("pi");
const board = ids.thing("b1", CanvasKind);
const initial: Card = {
	id: "note-1",
	x: 40,
	y: 60,
	width: 200,
	height: 136,
	color: "yellow",
	z: 1,
	version: 3,
	body: { kind: "note", text: "Lighting reference" },
};

function Page() {
	return <PageView current page={usePageView()} />;
}

let page: PageStandIns;
let calls: CardChange[][];
let images = 0;
let reject = false;
let pending: Promise<void> | undefined;
let afterPush: Promise<void> | undefined;
let push: (cards: Card[]) => void;
beforeEach(async () => {
	calls = [];
	images = 0;
	pending = undefined;
	afterPush = undefined;
	reject = false;
	let rows = [initial];
	const cards = standInRows("cards", ordered(Card, { key: ["id"] }), rows);
	push = (next) => {
		rows = next;
		cards.set(next);
	};
	const undo = standInValue<boolean>(false);
	const redo = standInValue<boolean>(false);
	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Home",
				things: [{ thing: board, kind: CanvasKind.name, name: "Mood board", ticks: ["read", "edit"] }],
			},
			serve: [
				cards,
				standIn(CanvasKind, ({ self }) => ({
					cards: () => cards.list(self, "cards").value,
					canUndo: () => undo.watch(self),
					canRedo: () => redo.watch(self),
					readPage: async () => ({ cards: rows, more: 0 }),
					apply: async ({ changes }) => {
						calls.push([...changes]);
						await pending;
						if (reject) {
							throw invalid("args", "version", { message: messages.message("changed") });
						}
						for (const { id, expectedVersion, card } of changes) {
							const existing = rows.find((item) => item.id === id);
							assert.equal(existing?.version ?? 0, expectedVersion);
							const kept = rows.filter((item) => item.id !== id);
							push(
								card === null
									? kept
									: [
											...kept,
											{ ...card, id, z: existing?.z ?? rows.length + 1, version: expectedVersion + 1 },
										],
							);
						}
						undo.set(true);
						await afterPush;
						return { cards: rows };
					},
					importImage: async () => {
						images++;
						return { cards: [] };
					},
					readImage: async () => ({ src: "data:image/png;base64,AAAA" }),
					readMediaUrl: async () => ({ url: "data:image/png;base64,AAAA", storage: "local" as const }),
					connectStatus: async () => ({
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
					}),
					listRuns: async () => ({ runs: [] }),
					issueUploadUrl: async () => {
						throw invalid("args", "offline");
					},
					listModels: async () => ({ models: [] }),
					listWorkflows: async () => ({ workflows: [], next: null }),
					workflowInterface: async () => {
						throw invalid("args", "offline");
					},
					estimateCost: async () => {
						throw invalid("args", "offline");
					},
					preflightWorkflow: async () => {
						throw invalid("args", "offline");
					},
					startGeneration: async () => {
						throw invalid("args", "offline");
					},
					startWorkflowRun: async () => {
						throw invalid("args", "offline");
					},
					proposeRun: async () => {
						throw invalid("args", "offline");
					},
					cancelRun: async () => {
						throw invalid("args", "offline");
					},
					undo: async () => {
						undo.set(false);
						redo.set(true);
						return { cards: [] };
					},
					redo: async () => {
						redo.set(false);
						undo.set(true);
						return { cards: [] };
					},
				})),
			],
			builtIns: ["things", "transcript", "mentions", "preferences"],
			facets: [{ name: "nodetool.canvas", facet: boardWeb }],
			address: `/w/${pi}/t/${board}?view=${CanvasView}`,
		},
		context,
	);
	page.render(<Page />);
	await page.screen.findByText("Lighting reference");
});
afterEach(async () => {
	if (page) {
		await page.close(context);
	}
});

it("uses the current item version and the user's own history", async () => {
	const note = page.screen.getByText("Lighting reference");
	await page.user.dblClick(note);
	const edit = await page.screen.findByRole("textbox", { name: "Note" });
	await page.user.clear(edit);
	await page.user.type(edit, "Morning light");
	await page.user.click(page.screen.getByRole("button", { name: "Save" }));
	await page.screen.findByText("Morning light");
	assert.equal(calls.length, 1);
	assert.deepEqual(calls[0]?.[0], {
		id: initial.id,
		expectedVersion: 3,
		card: { x: 40, y: 60, width: 200, height: 136, color: "yellow", body: { kind: "note", text: "Morning light" } },
	});
	const undo = page.screen.getByRole("button", { name: "Undo" });
	await waitFor(() => assert.ok(!undo.hasAttribute("disabled")));
	await page.user.click(undo);
	await waitFor(() => assert.ok(!page.screen.getByRole("button", { name: "Redo" }).hasAttribute("disabled")));
	assert.deepEqual(page.errors, []);
});

it("uses the live grant and never mounts a second app", async () => {
	assert.ok(document.querySelector("iframe") === null);
	assert.ok(page.screen.getByRole("button", { name: "Add note" }));
	page.behavior.setTicks(board, ["read"]);
	await waitFor(() => assert.ok(page.screen.queryByRole("button", { name: "Add note" }) === null));
	await page.user.dblClick(page.screen.getByText("Lighting reference"));
	assert.ok(page.screen.queryByRole("textbox") === null);
	push([{ ...initial, version: 4, body: { kind: "note", text: "Other viewer" } }]);
	await within(viewport()).findByText("Other viewer");
	await waitFor(() => assert.equal(document.querySelector("[data-canvas-reader]")?.textContent, "Other viewer"));
	page.behavior.setTicks(board, []);
	await waitFor(() => assert.equal(page.screen.queryAllByText("Other viewer").length, 0));
	assert.ok(document.querySelector("[data-canvas-reader]") === null);
	assert.equal(calls.length, 0);
	assert.deepEqual(page.errors, []);
});

it("keeps a local draft after a concurrent edit without sending a stale overwrite", async () => {
	await page.user.dblClick(page.screen.getByText("Lighting reference"));
	const input = await page.screen.findByRole("textbox", { name: "Note" });
	await page.user.clear(input);
	await page.user.type(input, "My version");
	push([{ ...initial, version: 4, body: { kind: "note", text: "Remote" } }]);
	await page.screen.findByText(/Someone changed that card/);
	assert.equal((input as HTMLTextAreaElement).value, "My version");
	assert.equal(calls.length, 0);
	await page.user.click(page.screen.getByRole("button", { name: "Save as new card" }));
	await page.screen.findByText("My version");
	await page.screen.findByText("Remote");
	assert.equal(calls.length, 1);
	assert.equal(calls[0][0].expectedVersion, 0);
	assert.notEqual(calls[0][0].id, initial.id);
	assert.deepEqual(page.errors, []);
});

it("adds and removes a note with one mutation per gesture", async () => {
	await page.user.click(page.screen.getByRole("button", { name: "Add note" }));
	const field = await page.screen.findByRole("textbox", { name: "Note" });
	await page.user.type(field, "Keep this take");
	await page.user.click(page.screen.getByRole("button", { name: "Save" }));
	const node = await page.screen.findByText("Keep this take");
	assert.equal(calls[0]?.[0]?.expectedVersion, 0);
	await page.user.click(node);
	await page.user.click(page.screen.getByRole("button", { name: "Delete selection" }));
	await waitFor(() => assert.ok(page.screen.queryByText("Keep this take") === null));
	assert.equal(calls.length, 2);
	assert.equal(calls[1]?.[0]?.card, null);
	assert.equal(calls[1]?.[0]?.id, calls[0]?.[0]?.id);
	assert.deepEqual(page.errors, []);
});

it("keeps a rejected edit visible, dismisses the refusal and retries", async () => {
	await page.user.dblClick(page.screen.getByText("Lighting reference"));
	const field = await page.screen.findByRole("textbox", { name: "Note" });
	await page.user.clear(field);
	await page.user.type(field, "Rain");
	reject = true;
	await page.user.click(page.screen.getByRole("button", { name: "Save" }));
	await page.screen.findByText(/Someone changed that card/);
	assert.deepEqual(
		calls.map((c) => c[0].expectedVersion),
		[3],
	);
	assert.equal((field as HTMLTextAreaElement).value, "Rain");
	await page.user.click(page.screen.getByRole("button", { name: "Dismiss" }));
	assert.ok(page.screen.queryByText(/Someone changed that card/) === null);
	reject = false;
	await page.user.click(page.screen.getByRole("button", { name: "Save" }));
	await page.screen.findByText("Rain");
	assert.deepEqual(
		calls.map((c) => c[0].expectedVersion),
		[3, 3],
	);
	assert.deepEqual(page.errors, []);
});

function viewport() {
	const view = document.querySelector<HTMLElement>("[data-canvas-viewport]");
	assert.ok(view);
	return view;
}

it("returns keyboard focus from a dismissed color picker and a saved draft", async () => {
	await page.user.dblClick(page.screen.getByText("Lighting reference"));
	await page.screen.findByRole("textbox", { name: "Note" });
	await page.user.click(within(page.screen.getByRole("dialog")).getByRole("button", { name: "Purple" }));
	await page.user.keyboard("{Escape}");
	await waitFor(() => assert.ok(page.screen.queryByRole("textbox") === null));
	await waitFor(() => assert.ok(viewport().contains(document.activeElement)));
	await page.user.keyboard("{Enter}");
	await page.screen.findByRole("textbox", { name: "Note" });
	assert.equal(document.activeElement?.tagName, "TEXTAREA");
	await page.user.keyboard("Window light");
	await page.user.keyboard("{Control>}{Enter}{/Control}");
	await waitFor(() => assert.equal(calls.length, 1));
	assert.equal(calls[0][0].card?.color, initial.color);
	await within(viewport()).findByText("Window light");
	await waitFor(() => assert.ok(viewport().contains(document.activeElement)));
	assert.deepEqual(page.errors, []);
});

const other: Card = { ...initial, id: "note-2", z: 2, x: 310, body: { kind: "note", text: "Other idea" } };
it("keeps shift-click deselection and keyboard selection independent of focus", async () => {
	push([initial, other]);
	const b = await page.screen.findByText("Other idea");
	const a = page.screen.getByText("Lighting reference");
	await page.user.click(a);
	await page.user.keyboard("{Shift>}");
	await page.user.click(b);
	await page.user.click(a);
	await page.user.keyboard("{/Shift}");
	const picked = () =>
		[...document.querySelectorAll<HTMLElement>("[data-stage-item-id][data-selected]")].map(
			(el) => el.dataset.stageItemId,
		);
	assert.deepEqual(picked(), [other.id]);
	const tile = a.closest<HTMLElement>("[data-stage-item-id]");
	assert.ok(tile);
	tile.focus();
	await page.user.keyboard(" ");
	assert.deepEqual(picked(), [initial.id, other.id]);
	await page.user.keyboard("{ArrowDown}");
	await waitFor(() => assert.equal(calls.length, 1));
	assert.deepEqual(
		calls[0].map((change) => change.card?.y),
		[61, 61],
	);
});

it("allows readers to pan and reach cards with the keyboard while edits stay unavailable", async () => {
	push([initial, other]);
	page.behavior.setTicks(board, ["read"]);
	await waitFor(() => assert.ok(page.screen.queryByRole("button", { name: "Add note" }) === null));
	const surface = viewport();
	surface.focus();
	const before = surface.style.backgroundPosition;
	await page.user.keyboard("{ArrowLeft}");
	assert.notEqual(surface.style.backgroundPosition, before);
	await page.user.keyboard("{End}");
	await waitFor(() => assert.equal(document.activeElement?.getAttribute("data-stage-item-id"), other.id));
	await page.user.keyboard("{Home}");
	await waitFor(() => assert.equal(document.activeElement?.getAttribute("data-stage-item-id"), initial.id));
	await page.user.keyboard("{Escape}");
	assert.ok(document.activeElement === surface);
	await page.user.keyboard("{Home}");
	assert.equal(document.activeElement?.getAttribute("data-stage-item-id"), initial.id);
	await page.user.keyboard("{Delete}{Enter}");
	assert.ok(page.screen.queryByRole("textbox") === null);
	assert.equal(calls.length, 0);
});

it("opens the full live text of a card for a reader without exposing edit controls", async () => {
	const full = `An opening paragraph.\n\n${"A longer line of text. ".repeat(120)}Last line.`;
	push([{ ...initial, version: 4, body: { kind: "note", text: full } }]);
	page.behavior.setTicks(board, ["read"]);
	await waitFor(() => assert.ok(page.screen.queryByRole("button", { name: "Add note" }) === null));
	viewport().focus();
	await page.user.keyboard("{Home}{Enter}");
	const reader = () => document.querySelector<HTMLElement>("[data-canvas-reader]");
	await waitFor(() => assert.ok(reader()?.textContent === full));
	assert.ok(page.screen.queryByRole("textbox") === null);
	assert.ok(page.screen.queryByRole("button", { name: "Save" }) === null);
	push([{ ...initial, version: 5, body: { kind: "note", text: "Revised" } }]);
	await waitFor(() => assert.equal(reader()?.textContent, "Revised"));
	push([]);
	await page.screen.findByText("This card is no longer on the board.");
	await page.user.keyboard("{Escape}");
	await waitFor(() => assert.ok(reader() === null));
	assert.equal(calls.length, 0);
});

it("opens a card for a reader on tap and keeps the sheet closed on pan or pinch", async () => {
	page.behavior.setTicks(board, ["read"]);
	await waitFor(() => assert.ok(page.screen.queryByRole("button", { name: "Add note" }) === null));
	const view = viewport();
	const note = page.screen.getByText("Lighting reference");
	const finger = { pointerId: 7, button: 0, pointerType: "touch", clientX: 120, clientY: 110 };
	const away = { ...finger, clientX: 160 };
	const second = { ...away, pointerId: 8 };
	const reader = () => document.querySelector<HTMLElement>("[data-canvas-reader]");
	fireEvent.pointerDown(note, finger);
	fireEvent.pointerMove(view, away);
	fireEvent.pointerMove(view, finger);
	fireEvent.pointerUp(view, finger);
	fireEvent.pointerDown(note, finger);
	fireEvent.pointerDown(view, second);
	fireEvent.pointerUp(view, second);
	fireEvent.pointerUp(view, finger);
	fireEvent.pointerDown(note, finger);
	fireEvent.pointerCancel(view, finger);
	await page.user.keyboard("{ArrowDown}");
	assert.ok(reader() === null);
	fireEvent.pointerDown(note, finger);
	fireEvent.pointerUp(view, { ...finger, clientX: 122 });
	await waitFor(() => assert.equal(reader()?.textContent, "Lighting reference"));
	assert.equal(calls.length, 0);
});

it("captures a pan on the stable viewport and resets every contact on Escape", async () => {
	const view = viewport();
	const capture: number[] = [];
	view.setPointerCapture = (id) => capture.push(id);
	await page.user.click(page.screen.getByRole("button", { name: "Pan" }));
	fireEvent.pointerDown(page.screen.getByText("Lighting reference"), {
		pointerId: 7,
		button: 0,
		clientX: 50,
		clientY: 40,
	});
	assert.deepEqual(capture, [7]);
	fireEvent.pointerDown(view, { pointerId: 9, button: 0, clientX: 70, clientY: 90 });
	// First Escape cancels active gesture and resets every contact without resetting the tool.
	await page.user.keyboard("{Escape}");
	assert.equal(view.dataset.tool, "pan");
	// Second Escape (now idle) resets tool back to select.
	await page.user.keyboard("{Escape}");
	assert.equal(view.dataset.tool, "select");
	const target = page.screen.getByText("Lighting reference");
	fireEvent.pointerDown(target, { pointerId: 11, button: 0, clientX: 70, clientY: 90 });
	fireEvent.pointerMove(view, { pointerId: 11, clientX: 90, clientY: 110 });
	fireEvent.pointerUp(view, { pointerId: 11, clientX: 90, clientY: 110 });
	await waitFor(() => assert.equal(calls.length, 1));
	assert.equal(calls[0]?.[0]?.id, initial.id);
});

it("cancels an active drag when Escape is pressed from sibling chrome without committing (ASTRA-9)", async () => {
	const view = viewport();
	const target = page.screen.getByText("Lighting reference");
	const zoomIn = page.screen.getByRole("button", { name: "Zoom in" });
	fireEvent.pointerDown(target, { pointerId: 21, button: 0, buttons: 1, clientX: 70, clientY: 90 });
	fireEvent.pointerMove(view, { pointerId: 21, buttons: 1, clientX: 120, clientY: 130 });
	zoomIn.focus();
	await page.user.keyboard("{Escape}");
	fireEvent.pointerUp(view, { pointerId: 21, clientX: 120, clientY: 130 });
	assert.equal(calls.length, 0);
});

it("rejects oversized frame move exceeding MAX_CHANGES and shows tooManySelected feedback (ASTRA-18)", async () => {
	const frame: Card = {
		...initial,
		id: "big-frame",
		z: 1,
		x: 0,
		y: 0,
		width: 800,
		height: 800,
		body: { kind: "frame", text: "Huge group" },
	};
	const cards: Card[] = [
		frame,
		...Array.from(
			{ length: 64 },
			(_, i): Card => ({
				...initial,
				id: `card-${i}`,
				z: i + 2,
				x: 40 + (i % 8) * 60,
				y: 40 + Math.floor(i / 8) * 60,
				width: 40,
				height: 40,
				body: { kind: "note", text: `N${i}` },
			}),
		),
	];
	push(cards);
	await page.screen.findByText("Huge group");
	const view = viewport();
	const frameTile = document.querySelector<HTMLElement>('[data-stage-item-id="big-frame"]');
	assert.ok(frameTile);
	fireEvent.pointerDown(frameTile, { pointerId: 31, button: 0, buttons: 1, clientX: 10, clientY: 10 });
	fireEvent.pointerMove(view, { pointerId: 31, buttons: 1, clientX: 50, clientY: 50 });
	fireEvent.pointerUp(view, { pointerId: 31, clientX: 50, clientY: 50 });
	await page.screen.findByText("Select fewer cards to edit them together.");
	assert.equal(calls.length, 0);
});

it("consumes edit keys and ignores stray drags while a write is pending", async () => {
	const blocked = Promise.withResolvers<void>();
	pending = blocked.promise;
	const node = page.screen.getByText("Lighting reference");
	await page.user.click(node);
	const area = viewport();
	area.focus();
	await page.user.keyboard("{ArrowRight}");
	await waitFor(() => assert.equal(calls.length, 1));
	try {
		const before = area.style.backgroundPosition;
		fireEvent.pointerDown(node, { pointerId: 13, button: 0, clientX: 60, clientY: 80 });
		fireEvent.pointerMove(area, { pointerId: 13, clientX: 180, clientY: 110 });
		fireEvent.pointerUp(area, { pointerId: 13, clientX: 180, clientY: 110 });
		assert.equal(fireEvent.keyDown(area, { key: "Delete" }), false);
		assert.equal(fireEvent.keyDown(area, { key: "z", ctrlKey: true }), false);
		assert.equal(area.style.backgroundPosition, before);
		assert.equal(calls.length, 1);
	} finally {
		blocked.resolve();
	}
});

it("closes a sheet when edit permission disappears and can open a fresh sheet after regrant", async () => {
	await page.user.dblClick(page.screen.getByText("Lighting reference"));
	await page.screen.findByRole("textbox", { name: "Note" });
	page.behavior.setTicks(board, ["read"]);
	await waitFor(() => assert.ok(page.screen.queryByRole("textbox") === null));
	page.behavior.setTicks(board, ["read", "edit"]);
	await page.user.click(await page.screen.findByRole("button", { name: "Add note" }));
	const input = await page.screen.findByRole("textbox", { name: "Note" });
	assert.equal((input as HTMLTextAreaElement).value, "");
	assert.equal(calls.length, 0);
});

it("narrows a group on a plain tap without losing group drag", async () => {
	push([initial, other]);
	const b = await page.screen.findByText("Other idea");
	const a = page.screen.getByText("Lighting reference");
	await page.user.click(a);
	await page.user.keyboard("{Shift>}");
	await page.user.click(b);
	await page.user.keyboard("{/Shift}");
	assert.equal(document.querySelectorAll("[data-selected]").length, 2);
	await page.user.click(a);
	assert.equal(document.querySelectorAll("[data-selected]").length, 1);
	assert.ok(a.closest("[data-selected]"));
	await page.user.click(page.screen.getByRole("button", { name: "Edit" }));
	assert.equal(((await page.screen.findByRole("textbox")) as HTMLTextAreaElement).value, "Lighting reference");
});

it("keeps the preview visible until a delayed drag settles and rolls back a refusal", async () => {
	const blocked = Promise.withResolvers<void>();
	pending = blocked.promise;
	reject = true;
	const node = page.screen.getByText("Lighting reference");
	const area = viewport();
	const transform = () => node.closest<HTMLElement>("[data-stage-item-id]")?.style.transform;
	const before = transform();
	try {
		fireEvent.pointerDown(node, { pointerId: 17, button: 0, clientX: 110, clientY: 120 });
		fireEvent.pointerMove(area, { pointerId: 17, clientX: 180, clientY: 190 });
		fireEvent.pointerUp(area, { pointerId: 17, clientX: 180, clientY: 190 });
		await waitFor(() => assert.equal(calls.length, 1));
		assert.notEqual(transform(), before);
		assert.equal(calls[0][0].card?.x, initial.x + 70);
	} finally {
		blocked.resolve();
	}
	await page.screen.findByText(/Someone changed that card/);
	await waitFor(() => assert.equal(transform(), before));
});

it("rebases the pinch when the first contact of three lifts", async () => {
	const view = viewport();
	for (const [pointerId, clientX] of [
		[1, 50],
		[2, 80],
		[3, 200],
	]) {
		fireEvent.pointerDown(view, { pointerId, button: 0, clientX, clientY: 10 });
	}
	const before = view.style.backgroundSize;
	fireEvent.pointerUp(view, { pointerId: 1, clientX: 50, clientY: 10 });
	fireEvent.pointerMove(view, { pointerId: 3, clientX: 200, clientY: 10 });
	await page.user.keyboard("{Escape}");
	assert.equal(view.style.backgroundSize, before);
});

it("keeps an image error outside the draft and blocks image drops while writing", async () => {
	const invalidFile = new File(["text"], "notes.txt", { type: "text/plain" });
	const drop = () => fireEvent.drop(viewport(), { dataTransfer: { files: [invalidFile] } });
	drop();
	await page.screen.findByText(/Choose a PNG/);
	await page.user.click(page.screen.getByRole("button", { name: "Add note" }));
	await page.screen.findByRole("textbox");
	assert.ok(page.screen.queryByText(/Choose a PNG/) === null);
	drop();
	await page.user.keyboard("a");
	assert.ok(page.screen.queryByText(/Choose a PNG/) === null);
	assert.equal(calls.length, 0);
});

it("does not import an image after the holder loses edit access during decode", async () => {
	const original = globalThis.createImageBitmap;
	const bitmap = Promise.withResolvers<ImageBitmap>();
	let requested = 0;
	globalThis.createImageBitmap = () => {
		requested++;
		return bitmap.promise;
	};
	try {
		const file = new File(["pixels"], "image.png", { type: "image/png" });
		fireEvent.drop(viewport(), { dataTransfer: { files: [file] } });
		fireEvent.drop(viewport(), { dataTransfer: { files: [file] } });
		await page.screen.findByText(/Wait for the current edit/);
		assert.equal(requested, 1);
		page.behavior.setTicks(board, ["read"]);
		await waitFor(() => assert.ok(page.screen.queryByRole("button", { name: "Add note" }) === null));
		const closed = Promise.withResolvers<void>();
		bitmap.resolve({ width: 200, height: 100, close: () => closed.resolve() });
		await closed.promise;
		await page.user.keyboard("{Home}");
		assert.equal(images, 0);
	} finally {
		globalThis.createImageBitmap = original;
	}
});

it("does not report its own live update as a conflict while waiting for an acknowledgement", async () => {
	const block = Promise.withResolvers<void>();
	afterPush = block.promise;
	await page.user.dblClick(page.screen.getByText("Lighting reference"));
	const field = await page.screen.findByRole("textbox");
	await page.user.clear(field);
	await page.user.type(field, "Already saved");
	try {
		await page.user.click(page.screen.getByRole("button", { name: "Save" }));
		await within(viewport()).findByText("Already saved");
		assert.ok(page.screen.queryByText(/Someone changed that card/) === null);
		assert.ok(page.screen.queryByText("Save as new card") === null);
		await page.user.keyboard("{Control>}{Enter}{/Control}");
		assert.equal(calls.length, 1);
	} finally {
		block.resolve();
	}
	await waitFor(() => assert.ok(page.screen.queryByRole("textbox") === null));
	assert.equal(document.activeElement?.getAttribute("data-stage-item-id"), initial.id);
	assert.deepEqual(page.errors, []);
});

it("resumes reading from the same card after closing it with Escape", async () => {
	push([initial, other]);
	page.behavior.setTicks(board, ["read"]);
	await waitFor(() => assert.ok(page.screen.queryByRole("button", { name: "Add note" }) === null));
	viewport().focus();
	await page.user.keyboard("{Home}{Enter}");
	const reader = () => document.querySelector("[data-canvas-reader]");
	await waitFor(() => assert.equal(reader()?.textContent, "Lighting reference"));
	await waitFor(() => assert.ok(document.activeElement?.closest("[role=dialog]")));
	await page.user.keyboard("{Escape}");
	await waitFor(() => assert.ok(reader() === null));
	await waitFor(() => assert.equal(document.activeElement?.getAttribute("data-stage-item-id"), initial.id));
	await page.user.keyboard("{PageDown}{Enter}");
	await waitFor(() => assert.equal(reader()?.textContent, "Other idea"));
	assert.equal(calls.length, 0);
});

it("restores keyboard focus to the edited card even if a different one is selected", async () => {
	push([initial, other]);
	await page.screen.findByText("Other idea");
	await page.user.click(page.screen.getByText("Lighting reference"));
	await page.user.keyboard("{Home}{PageDown}{Enter}");
	const input = (await page.screen.findByRole("textbox")) as HTMLTextAreaElement;
	assert.equal(input.value, "Other idea");
	await page.user.keyboard("{Escape}");
	await waitFor(() => assert.ok(page.screen.queryByRole("textbox") === null));
	await waitFor(() => assert.equal(document.activeElement?.getAttribute("data-stage-item-id"), other.id));
	await page.user.keyboard("{Enter}");
	assert.equal(((await page.screen.findByRole("textbox")) as HTMLTextAreaElement).value, "Other idea");
	assert.equal(calls.length, 0);
});

it("clears a rejected draft's error when the user cancels", async () => {
	await page.user.dblClick(page.screen.getByText("Lighting reference"));
	await page.user.type(await page.screen.findByRole("textbox"), "New lighting");
	reject = true;
	await page.user.click(await page.screen.findByRole("button", { name: "Save" }));
	await page.screen.findByText(/Someone changed that card/);
	await page.user.click(page.screen.getByRole("button", { name: "Cancel" }));
	await waitFor(() => assert.ok(page.screen.queryByRole("textbox") === null));
	await waitFor(() => assert.ok(page.screen.queryByText(/Someone changed that card/) === null));
	assert.deepEqual(page.errors, []);
});

it("rechecks the position of a new note if another card appears while writing", async () => {
	await page.user.click(page.screen.getByRole("button", { name: "Add note" }));
	await page.user.type(await page.screen.findByRole("textbox"), "New idea");
	const remote = { ...other, ...newCard("note", { x: 0, y: 0 }, [initial], "pink"), body: other.body };
	push([initial, remote]);
	await within(viewport()).findByText("Other idea");
	await page.user.click(page.screen.getByRole("button", { name: "Save" }));
	await within(viewport()).findByText("New idea");
	const note = calls[0][0].card;
	assert.ok(note);
	assert.ok(
		note.x + note.width <= remote.x ||
			note.x >= remote.x + remote.width ||
			note.y + note.height <= remote.y ||
			note.y >= remote.y + remote.height,
	);
	await waitFor(() => assert.equal(document.activeElement?.getAttribute("data-stage-item-id"), calls[0][0].id));
	assert.deepEqual(page.errors, []);
});

it("keeps the active view when a permission change remounts the board before camera storage settles", async () => {
	const zoomLabel = () => page.screen.getByRole("button", { name: "Reset zoom" }).textContent;
	await page.user.click(page.screen.getByRole("button", { name: "Zoom in" }));
	assert.equal(zoomLabel(), "125%");
	page.behavior.setTicks(board, ["read"]);
	await waitFor(() => assert.ok(page.screen.queryByRole("button", { name: "Add note" }) === null));
	await waitFor(() => assert.equal(zoomLabel(), "125%"));
	assert.deepEqual(calls, []);
});

it("uses a late Pi camera until the reader changes the view", async () => {
	const saved: Camera[] = [];
	function Framing({ camera }: { camera: Camera | null }) {
		const view = useViewport({ cards: [initial], camera, saveCamera: (c) => saved.push(c) });
		return (
			<button type="button" onClick={() => view.zoom(2)}>
				{view.camera.zoom}
			</button>
		);
	}
	page.render(<Framing camera={null} />);
	await page.screen.findByRole("button", { name: "1" });
	page.render(<Framing camera={{ x: 40, y: 60, zoom: 1.75 }} />);
	const button = await page.screen.findByRole("button", { name: "1.75" });
	assert.equal(saved.length, 0);
	await page.user.click(button);
	page.render(<Framing camera={{ x: 10, y: 20, zoom: 1.25 }} />);
	await page.screen.findByRole("button", { name: "3.5" });
	await waitFor(() => assert.equal(saved.length, 1));
	assert.equal(saved[0]?.zoom, 3.5);
});

for (const trigger of ["Save", "keyboard"]) {
	it(`closes an unchanged card by ${trigger} without writing a shared history entry`, async () => {
		await page.user.dblClick(page.screen.getByText("Lighting reference"));
		const input = await page.screen.findByRole("textbox", { name: "Note" });
		if (trigger === "Save") {
			await page.user.click(page.screen.getByRole("button", { name: "Save" }));
		} else {
			await page.user.clear(input);
			await page.user.type(input, "Lighting reference");
			await page.user.keyboard("{Control>}{Enter}{/Control}");
		}
		await waitFor(() => assert.ok(page.screen.queryByRole("textbox") === null));
		assert.deepEqual(calls, []);
		assert.deepEqual(page.errors, []);
	});
}

it("saves a color-only change without altering the note", async () => {
	await page.user.dblClick(page.screen.getByText("Lighting reference"));
	const input = await page.screen.findByRole("textbox", { name: "Note" });
	const form = input.closest("form");
	assert.ok(form);
	await page.user.click(within(form).getByRole("button", { name: "Green" }));
	await page.user.click(within(form).getByRole("button", { name: "Save" }));
	await waitFor(() => assert.ok(page.screen.queryByRole("textbox") === null));
	assert.equal(calls.length, 1);
	assert.equal(calls[0][0].card?.color, "green");
	assert.deepEqual(calls[0][0].card?.body, initial.body);
});

it("can keep the original text as a new card after a collaborator changes it", async () => {
	await page.user.dblClick(page.screen.getByText("Lighting reference"));
	await page.screen.findByRole("textbox", { name: "Note" });
	push([{ ...initial, version: 4, body: { kind: "note", text: "Remote" } }]);
	await page.user.click(await page.screen.findByRole("button", { name: "Save as new card" }));
	await within(viewport()).findByText("Lighting reference");
	assert.equal(calls[0][0].expectedVersion, 0);
	assert.notEqual(calls[0][0].id, initial.id);
});
