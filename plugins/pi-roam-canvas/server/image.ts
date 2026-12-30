import { Buffer } from "node:buffer";
import { MAX_IMAGE_BYTES, MAX_IMAGE_PIXELS } from "../contract.ts";
import { invalidEdit } from "./history.ts";

const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function jpegDimensions(bytes: Buffer): [number, number] | undefined {
	if (bytes.length < 4 || bytes.readUInt16BE() !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) {
		return;
	}
	for (let offset = 2; offset < bytes.length - 2; ) {
		if (bytes[offset++] !== 0xff) {
			return;
		}
		while (bytes[offset] === 0xff) {
			offset++;
		}
		const marker = bytes[offset++];
		if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
			continue;
		}
		if (marker === 0 || marker === 0xda || marker === 0xd9 || offset + 2 > bytes.length - 2) {
			return;
		}
		const length = bytes.readUInt16BE(offset);
		if (length < 2 || offset + length > bytes.length - 2) {
			return;
		}
		// In the SOF range, DHT, JPG and DAC do not describe frames.
		if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
			if (length < 11 || length !== 8 + 3 * bytes[offset + 7]) {
				return;
			}
			return [bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3)];
		}
		offset += length;
	}
}

function webpDimensions(bytes: Buffer): [number, number] | undefined {
	if (
		bytes.length < 26 ||
		bytes.toString("latin1", 0, 4) !== "RIFF" ||
		bytes.readUInt32LE(4) !== bytes.length - 8 ||
		bytes.toString("latin1", 8, 12) !== "WEBP"
	) {
		return;
	}
	const length = bytes.readUInt32LE(16);
	if (20 + length + (length % 2) > bytes.length) {
		return;
	}
	switch (bytes.toString("latin1", 12, 16)) {
		case "VP8X":
			if (length !== 10) {
				return;
			}
			return [1 + bytes.readUIntLE(24, 3), 1 + bytes.readUIntLE(27, 3)];
		case "VP8L": {
			if (length < 5 || bytes[20] !== 0x2f) {
				return;
			}
			const packed = bytes.readUInt32LE(21);
			if (packed >>> 29) {
				return;
			}
			return [1 + (packed & 0x3fff), 1 + ((packed >>> 14) & 0x3fff)];
		}
		case "VP8 ":
			if (length < 10 || bytes.readUIntBE(23, 3) !== 0x9d012a) {
				return;
			}
			return [bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff];
	}
}

/** Accept bounded raster data only. Remote URLs, SVG and mislabeled bytes stay out of the board. */
export function imageBytes(src: string): number {
	const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(src);
	if (!match) {
		throw invalidEdit("invalidCard");
	}
	const bytes = Buffer.from(match[2], "base64");
	if (bytes.length > MAX_IMAGE_BYTES || bytes.toString("base64") !== match[2]) {
		throw invalidEdit("invalidCard");
	}
	let dimensions: [number, number] | undefined;
	if (
		match[1] === "png" &&
		bytes.length >= 45 &&
		bytes.subarray(0, 8).equals(PNG) &&
		bytes.readUInt32BE(8) === 13 &&
		bytes.toString("latin1", 12, 16) === "IHDR" &&
		bytes.toString("latin1", bytes.length - 8, bytes.length - 4) === "IEND"
	) {
		dimensions = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
	} else if (match[1] === "jpeg") {
		dimensions = jpegDimensions(bytes);
	} else if (match[1] === "webp") {
		dimensions = webpDimensions(bytes);
	}
	if (!dimensions || !dimensions[0] || !dimensions[1] || dimensions[0] * dimensions[1] > MAX_IMAGE_PIXELS) {
		throw invalidEdit("invalidCard");
	}
	return bytes.length;
}
