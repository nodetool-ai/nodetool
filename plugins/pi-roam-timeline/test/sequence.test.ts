import assert from "node:assert/strict";
import { it } from "node:test";
import type { Clip, Edit } from "../contract.ts";
import { applyEdits, emptyCut, InvalidEdit, insertMedia } from "../sequence/edit.ts";
import { asTimeline, subtitles } from "../sequence/export.ts";
import { dragClip, freeStart, timecode } from "../sequence/time.ts";

const title = (id: string, startMs: number): Extract<Edit, { op: "addText" }> => ({
	op: "addText",
	id,
	trackId: "titles",
	startMs,
	durationMs: 2000,
	text: id,
});
const source: Clip = {
	id: "visit",
	trackId: "picture",
	startMs: 2000,
	durationMs: 4000,
	body: { kind: "video", mediaId: "river", name: "Dusk", inPointMs: 1000, sourceDurationMs: 6000, byteLength: 128 },
};

it("applies simultaneous swaps without changing the prior cut and rejects collisions", () => {
	const cut = applyEdits(emptyCut(), [title("A", 0), title("B", 2000)]);
	const swap = applyEdits(cut, [
		{ op: "update", id: "A", startMs: 2000 },
		{ op: "update", id: "B", startMs: 0 },
	]);
	assert.deepEqual(
		swap.clips.map(({ id }) => id),
		["B", "A"],
	);
	assert.equal(freeStart(cut, "titles", 100, 1000), 4000);
	assert.equal(freeStart(cut, "picture", 100, 1000), 100);
	for (const edit of [
		title("C", 1000),
		title("B", 4000),
		{ op: "deleteTrack", id: "titles" },
		{ op: "deleteTrack", id: "picture" },
		{ op: "update", id: "A", trackId: "audio" },
		{ op: "update", id: "A", text: " " },
		{ op: "update", id: "A", startMs: 3_600_000 },
		{ op: "split", id: "A", atMs: 99, rightId: "tiny" },
	] satisfies Edit[]) {
		assert.throws(() => applyEdits(cut, [edit]), InvalidEdit);
	}
	assert.deepEqual(
		cut.clips.map(({ id }) => id),
		["A", "B"],
	);
});

it("keeps source offsets through split, edge trims, duplicate and export", () => {
	const cut = insertMedia(emptyCut(), source);
	const split = applyEdits(cut, [{ op: "split", id: source.id, atMs: 3500, rightId: "night" }]);
	const [left, right] = split.clips;
	assert.equal(left.durationMs, 1500);
	assert.equal(right.startMs, 3500);
	assert.equal(right.durationMs, 2500);
	assert.deepEqual(right.body, { ...source.body, inPointMs: 2500 });
	assert.equal(dragClip(split, left, "move", 300).startMs, 2000);
	assert.equal(dragClip(split, right, "start", -5000).startMs, 3500);
	assert.equal(dragClip(split, right, "end", 5000).durationMs, 3500);
	assert.equal(dragClip(split, left, "start", -5000).inPointMs, 0);
	assert.throws(() => applyEdits(split, [{ op: "update", id: "night", durationMs: 3501 }]), InvalidEdit);
	const duplicate = applyEdits(split, [{ op: "duplicate", id: "night", copyId: "echo", startMs: 7500 }]);
	assert.deepEqual(duplicate.clips[2].body, right.body);
	const sequence = asTimeline(duplicate, "Evening");
	assert.equal(sequence.durationMs, 10_000);
	assert.equal(sequence.document.clips[2].inPointMs, 2500);
	assert.equal(sequence.document.clips[2].currentAssetId, "river");
	assert.equal(timecode(sequence.durationMs), "00:10.000");
});

it("keeps the topmost title and its absolute time in sequence and subtitle exports", () => {
	const cut = applyEdits(emptyCut(), [
		title("A", 0),
		{ op: "addTrack", id: "front", type: "overlay", name: "Opening" },
		{ op: "updateTrack", id: "titles", visible: false },
		{ ...title("B", 1600), trackId: "front" },
	]);
	const sequence = asTimeline(cut, "Names");
	assert.deepEqual(
		sequence.document.tracks.map(({ id }) => id),
		["front", "titles", "picture", "audio"],
	);
	assert.equal(sequence.document.clips[1].textStyle?.text, "B");
	assert.equal(subtitles(cut, "srt"), "1\n00:00:01,600 --> 00:00:03,600\nB\n");
	assert.equal(subtitles(cut, "vtt"), "WEBVTT\n\n00:00:01.600 --> 00:00:03.600\nB\n");
});
