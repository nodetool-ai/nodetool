import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { it } from "node:test";
import { imageBytes } from "../server/image.ts";

const jpeg = Buffer.from(
	"/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAj/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJUAB//Z",
	"base64",
);
const webp = Buffer.from("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==", "base64");
const src = (type: "jpeg" | "webp", bytes: Buffer) => `data:image/${type};base64,${bytes.toString("base64")}`;

it("reads JPEG dimensions after marker fill, TEM and standalone restart markers", () => {
	for (const marker of [[255], [255, 255, 1], [255, 0xd7]]) {
		const bytes = Buffer.concat([jpeg.subarray(0, 2), Buffer.from(marker), jpeg.subarray(2)]);
		assert.equal(imageBytes(src("jpeg", bytes)), bytes.length);
	}
});

it("recognizes JPEG frame headers beyond the baseline and progressive encodings", () => {
	const bytes = Buffer.from(jpeg);
	const offset = bytes.indexOf(Buffer.from([0xff, 0xc0])) + 1;
	assert.ok(offset > 0);
	for (const marker of [0xc5, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xcf]) {
		bytes[offset] = marker;
		assert.equal(imageBytes(src("jpeg", bytes)), bytes.length);
	}
	bytes[offset] = 0xc4;
	assert.throws(() => imageBytes(src("jpeg", bytes)));
});

it("reads compact 1x1 lossless WebP headers without requiring a larger VP8X header", () => {
	for (const length of [26, 28, webp.length]) {
		const bytes = Buffer.from(webp.subarray(0, length));
		bytes.writeUInt32LE(length - 8, 4);
		bytes.writeUInt32LE(length - 21, 16);
		assert.equal(imageBytes(src("webp", bytes)), length);
	}
});

it("rejects malformed, truncated and oversized frame headers with the localized error", () => {
	const oversized = Buffer.from(webp);
	oversized.writeUInt32LE(0x0fffffff, 21);
	const unsupported = Buffer.from(webp);
	unsupported.writeUInt32LE(0x20000000, 21);
	const overrun = Buffer.from(webp);
	overrun.writeUInt32LE(webp.length, 16);
	for (const bytes of [oversized, unsupported, overrun, webp.subarray(0, 3), webp.subarray(0, 24)]) {
		assert.throws(() => imageBytes(src("webp", bytes)), /invalidCard/);
	}
	for (const bytes of [
		jpeg.subarray(0, 1),
		Buffer.from([255, 216, 255, 255, 217]),
		Buffer.from([255, 216, 255, 224, 255, 255, 255, 217]),
	]) {
		assert.throws(() => imageBytes(src("jpeg", bytes)), /invalidCard/);
	}
});
