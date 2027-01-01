import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context, invalid } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, standIn, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { PageView, usePageView } from "@earendil-works/pi-roam/v1/web";
import type { ConnectStatus } from "@nodetool-ai/pi-roam-shared/connect.ts";
import { fireEvent, waitFor } from "@testing-library/dom";
import { type Edit, type ImportNodeToolMedia, type Sequence, TimelineKind, TimelineView } from "../contract.ts";
import { messages } from "../messages.ts";
import { applyEdits, emptyCut, insertMedia } from "../sequence/edit.ts";
import timelineWeb from "../web.tsx";

const pi = ids.workspace("pi");
const timeline = ids.thing("t1", TimelineKind);
function Page() {
	return <PageView current page={usePageView()} />;
}

let page: PageStandIns;
let calls: Edit[][];
let reject: boolean;
let failMedia: boolean;
let mediaReads: number;
let connectOnline: boolean;
let importedRemote: ImportNodeToolMedia[];
let latest: Sequence;
let push: (edits: Edit[]) => void;
let pushSequence: (next: Sequence) => void;
const makeStatus = (online: boolean): ConnectStatus => ({
	configured: online,
	online,
	connectionId: online ? "conn-1" : null,
	serverVersion: online ? "1.0.0" : null,
	minVersion: "0.0.0",
	versionTooOld: false,
	paidRunsEnabled: online,
	dailyBudgetUsd: online ? 10 : null,
	spentTodayUsd: online ? 1.5 : 0,
	reservedTodayUsd: 0,
	budgetRemainingUsd: online ? 8.5 : null,
	autoApproveCapUsd: null,
	lastCheckedAt: null,
	lastError: null,
});
beforeEach(async () => {
	calls = [];
	reject = false;
	failMedia = false;
	mediaReads = 0;
	connectOnline = false;
	importedRemote = [];
	latest = { revision: 0, ...emptyCut() };
	const sequence = standInValue<Sequence>(latest);
	const undo = standInValue<boolean>(false);
	const redo = standInValue<boolean>(false);
	pushSequence = (next) => {
		latest = next;
		sequence.set(latest);
	};
	push = (edits) => {
		pushSequence({ ...applyEdits(latest, edits), revision: latest.revision + 1 });
	};
	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Home",
				things: [{ thing: timeline, kind: TimelineKind.name, name: "Rough cut", ticks: ["read", "edit"] }],
			},
			serve: [
				standIn(TimelineKind, ({ self }) => ({
					sequence: () => sequence.watch(self),
					canUndo: () => undo.watch(self),
					canRedo: () => redo.watch(self),
					apply: async ({ expectedRevision, edits }) => {
						calls.push([...edits]);
						assert.equal(expectedRevision, latest.revision);
						if (reject) {
							throw invalid("args", "editing", { message: messages.message("overlap") });
						}
						push([...edits]);
						undo.set(true);
						return { revision: latest.revision };
					},
					uploadMediaChunk: async () => assert.fail("unexpected media chunk"),
					importMedia: async () => assert.fail("unexpected media import"),
					importNodeToolMedia: async (file) => {
						importedRemote.push(file);
						const next = insertMedia(latest, {
							id: file.id,
							trackId: file.trackId,
							startMs: file.startMs,
							durationMs: file.durationMs,
							body: {
								kind: file.kind,
								mediaId: `m-${file.id}`,
								name: file.name,
								inPointMs: 0,
								sourceDurationMs: file.kind === "image" ? 0 : file.durationMs,
								byteLength: file.byteLength,
								storage: "nodetool",
								assetRef: file.assetRef,
							},
						});
						pushSequence({ ...next, revision: latest.revision + 1 });
						return { revision: latest.revision };
					},
					readMedia: async () => {
						mediaReads++;
						if (failMedia) {
							throw invalid("args", "media", { message: messages.message("missing") });
						}
						return { mime: "image/png" as const, data: new Uint8Array([137, 80, 78, 71]), totalBytes: 4 };
					},
					undo: async () => {
						undo.set(false);
						redo.set(true);
						return { revision: latest.revision + 1 };
					},
					redo: async () => assert.fail("unexpected redo"),
					connectStatus: async () => makeStatus(connectOnline),
					issueUploadUrl: async () => ({
						url: "/x/nodetool.connect/upload/pi/t1?token=test",
						expiresAt: Date.now() + 60_000,
					}),
					issueMediaUrl: async ({ mediaId }) => ({
						url: `/x/nodetool.connect/media/pi/t1/${mediaId}/original?token=test`,
						expiresAt: Date.now() + 60_000,
					}),
					ensureProject: async () => ({ projectId: "proj-1", created: false }),
					listModels: async () => ({
						models: [{ id: "veo-2", name: "Veo 2", provider: "google" }],
					}),
					estimateCost: async () => ({
						estimatedUsd: 0.4,
						unitPriceUsd: 0.4,
						billingUnit: "clip",
						currency: "USD",
						priceSource: "catalog",
						breakdown: null,
						assumptions: [],
						warnings: [],
						declinedReason: null,
					}),
					generateClip: async ({ provider, model, prompt }) => ({
						autoApproved: true,
						requestId: null,
						estimatedUsd: 0.4,
						run: {
							runId: "run-1",
							connectionId: "conn-1",
							workspace: pi,
							thing: timeline,
							sessionId: null,
							kind: "generation",
							state: "done",
							requestId: null,
							jobId: null,
							provider,
							model,
							workflowId: null,
							summary: prompt,
							estimatedUsd: 0.4,
							finalUsd: 0.4,
							outputMediaIds: ["nt-gen-asset-1"],
							error: null,
							createdBy: "alice",
							createdAt: Date.now() as never,
							sentAt: Date.now() as never,
							completedAt: Date.now() as never,
						},
					}),
					listRuns: async () => ({ runs: [] }),
				})),
			],
			builtIns: ["things", "transcript", "mentions", "preferences"],
			facets: [{ name: "nodetool.timeline", facet: timelineWeb }],
			address: `/w/${pi}/t/${timeline}?view=${TimelineView}`,
		},
		context,
	);
	page.render(<Page />);
	await page.screen.findByText("Start a cut");
});

afterEach(async () => {
	if (page) {
		await page.close(context);
	}
});

const opening: Edit = { op: "addText", id: "scene", text: "Opening", startMs: 0, durationMs: 3000, trackId: "titles" };
async function click(name: string) {
	const button = await page.screen.findByRole("button", { name });
	await waitFor(() => assert.ok(!button.hasAttribute("disabled")));
	await page.user.click(button);
}
async function compose() {
	await click("Add text");
	const input = await page.screen.findByRole<HTMLInputElement>("textbox", { name: "Text" });
	await page.user.type(input, "Chapter one");
	return input;
}

it("edits a timed title, splits at the playhead and nudges the selected clip", async () => {
	await compose();
	await click("Bottom");
	await click("Save");
	const clip = await page.screen.findByRole("button", { name: "Chapter one" });
	const first = latest.clips[0];
	assert.deepEqual(first.body, { kind: "text", text: "Chapter one", position: "bottom" });
	assert.equal(clip.getAttribute("aria-pressed"), "true");
	const seek = page.screen.getByRole("slider", { name: "Playhead" });
	fireEvent.change(seek, { target: { value: "1000" } });
	await click("Split");
	await waitFor(() => assert.equal(page.screen.getAllByRole("button", { name: "Chapter one" }).length, 2));
	const [, right] = latest.clips;
	assert.equal(right.startMs, 1000);
	assert.equal(right.durationMs, first.durationMs - 1000);
	const selected = page.screen.getAllByRole("button", { name: "Chapter one" })[1];
	fireEvent.keyDown(selected, { key: "ArrowRight", shiftKey: true });
	await waitFor(() => assert.equal(selected.dataset.start, "2000"));
	await click("Undo");
	await waitFor(() => assert.ok(!page.screen.getByRole("button", { name: "Redo" }).hasAttribute("disabled")));
	assert.deepEqual(page.errors, []);
});

it("keeps a rejected draft and retries without losing the text or start time", async () => {
	const input = await compose();
	const start = page.screen.getByRole("textbox", { name: "Start (seconds)" });
	await page.user.clear(start);
	await page.user.type(start, "0.5");
	reject = true;
	await click("Save");
	await page.screen.findByText(/Clips on this track overlap/);
	assert.equal(input.value, "Chapter one");
	reject = false;
	await click("Save");
	await page.screen.findByRole("button", { name: "Chapter one" });
	assert.equal(latest.clips[0].startMs, 500);
	assert.equal(calls.length, 2);
	assert.deepEqual(page.errors, []);
});

it("saves a concurrent edit as a separate title without overwriting the collaborator", async () => {
	push([opening]);
	await click("Opening");
	await click("Edit clip");
	const input = await page.screen.findByRole<HTMLInputElement>("textbox", { name: "Text" });
	await page.user.clear(input);
	await page.user.type(input, "My title");
	push([{ op: "update", id: "scene", text: "New cut" }]);
	await page.screen.findByText(/The timeline changed/);
	assert.equal(input.value, "My title");
	await click("Add as new text");
	await page.screen.findByRole("button", { name: "My title" });
	assert.ok(page.screen.getByRole("button", { name: "New cut" }));
	assert.equal(latest.clips[1].startMs, 3000);
	assert.equal(calls.length, 1);
	assert.deepEqual(page.errors, []);
});

it("adds, hides, renames and deletes a track, and retries failed media loads", async () => {
	await click("Add track");
	await click("Audio");
	const name = await page.screen.findByRole<HTMLInputElement>("textbox", { name: "Track name" });
	await page.user.type(name, "Dialogue");
	await click("Save");
	await page.screen.findByRole("button", { name: "Edit track · Dialogue" });
	await click("Mute track · Dialogue");
	await page.screen.findByRole("button", { name: "Unmute track · Dialogue" });
	await click("Edit track · Dialogue");
	await click("Delete track");
	await waitFor(() => assert.ok(page.screen.queryByRole("button", { name: "Edit track · Dialogue" }) === null));

	failMedia = true;
	const withImage = insertMedia(latest, {
		id: "frame1",
		trackId: "picture",
		startMs: 0,
		durationMs: 3000,
		body: { kind: "image", mediaId: "m1", name: "Still.png", inPointMs: 0, sourceDurationMs: 0, byteLength: 4 },
	});
	pushSequence({ ...withImage, revision: latest.revision + 1 });
	await page.screen.findByText(/Could not load the media/);
	failMedia = false;
	await click("Try again");
	await page.screen.findByRole("img", { name: "Still.png" });
	assert.equal(mediaReads, 2);
	assert.deepEqual(page.errors, []);
});

it("lets viewers seek and export while blocking edits, then hides when read access goes away", async () => {
	await compose();
	page.behavior.setTicks(timeline, ["read"]);
	await page.screen.findByText("View only");
	assert.ok(page.screen.queryByRole("textbox") === null);
	assert.ok(page.screen.queryByRole("button", { name: "Add text" }) === null);
	push([opening]);
	await page.screen.findByRole("button", { name: "Opening" });
	await click("Export");
	await page.screen.findByRole("button", { name: "NodeTool timeline (.json)" });
	await page.screen.findByRole("button", { name: "Subtitles (.srt)" });
	await page.screen.findByRole("button", { name: "WebVTT (.vtt)" });
	page.behavior.setTicks(timeline, []);
	await waitFor(() => assert.ok(document.querySelector("[data-timeline]") === null));
	assert.equal(calls.length, 0);
	assert.deepEqual(page.errors, []);
});

it("streams NodeTool-backed media from signed URLs and disables Generate when offline", async () => {
	const generateBtn = await page.screen.findByRole("button", { name: "Generate" });
	assert.ok(generateBtn.hasAttribute("disabled"));
	const withRemote = insertMedia(latest, {
		id: "nt-still",
		trackId: "picture",
		startMs: 0,
		durationMs: 3000,
		body: {
			kind: "image",
			mediaId: "m-remote",
			name: "Remote.png",
			inPointMs: 0,
			sourceDurationMs: 0,
			byteLength: 12_000_000,
			storage: "nodetool",
			assetRef: "nt-asset-1",
		},
	});
	pushSequence({ ...withRemote, revision: latest.revision + 1 });
	const img = await page.screen.findByRole<HTMLImageElement>("img", { name: "Remote.png" });
	assert.match(
		img.getAttribute("src") ?? "",
		/^\/x\/nodetool\.connect\/media\/pi\/t1\/m-remote\/original\?token=test$/,
	);
	assert.equal(mediaReads, 0);
	assert.deepEqual(page.errors, []);
});
