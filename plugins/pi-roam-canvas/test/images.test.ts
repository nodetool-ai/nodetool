import assert from "node:assert/strict";
import { it } from "node:test";
import { createBoardImages } from "../board/images.ts";

it("shares reads across tiles, retries and drops removed images", async () => {
	let reads = 0;
	const images = createBoardImages(async (key) => key + String(++reads));
	const jobs = await Promise.all([images.read("a"), images.read("a")]);
	assert.deepEqual(jobs, ["a1", "a1"]);
	assert.equal(await images.read("a"), "a1");
	assert.equal(await images.read("a", true), "a2");
	assert.equal(await images.read("b"), "b3");
	images.retain(new Set(["b"]));
	assert.equal(await images.read("b"), "b3");
	assert.equal(await images.read("a"), "a4");
});

it("retries missing content without reusing data across boards", async () => {
	let runs = 0;
	const first = createBoardImages(async () => (++runs === 1 ? null : "first"));
	const second = createBoardImages(async () => "second");
	assert.equal(await first.read("a"), null);
	assert.equal(await first.read("a"), "first");
	assert.equal(await second.read("a"), "second");
});
