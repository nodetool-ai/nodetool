import { Buffer } from "node:buffer";
import { inflateSync } from "node:zlib";
import { HEIGHT, MAX_IMAGE_BYTES, WIDTH } from "../contract.ts";
import { refused } from "./history.ts";

const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

/** Browser imports are re-encoded as bounded, non-interlaced, 8-bit RGB(A) PNGs. */
export function checkImage(src: string): void {
	const match = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(src);
	if (!match) {
		throw refused("badImage");
	}
	const data = Buffer.from(match[1], "base64");
	if (
		data.length < 57 ||
		data.length > MAX_IMAGE_BYTES ||
		data.toString("base64") !== match[1] ||
		!data.subarray(0, 8).equals(PNG) ||
		data.readUInt32BE(8) !== 13 ||
		data.toString("ascii", 12, 16) !== "IHDR"
	) {
		throw refused("badImage");
	}
	const width = data.readUInt32BE(16);
	const height = data.readUInt32BE(20);
	const channels = data[25] === 6 ? 4 : data[25] === 2 ? 3 : 0;
	if (!width || width > WIDTH || !height || height > HEIGHT || !channels || data[24] !== 8 || data.readUIntBE(26, 3)) {
		throw refused("badImage");
	}
	const chunks: Buffer[] = [];
	for (let i = 33; i + 12 <= data.length; ) {
		const length = data.readUInt32BE(i);
		const type = data.toString("latin1", i + 4, i + 8);
		if (i + 12 + length > data.length || type === "acTL" || type === "IHDR") {
			throw refused("badImage");
		}
		if (type === "IDAT") {
			chunks.push(data.subarray(i + 8, i + 8 + length));
		}
		i += 12 + length;
		if (type === "IEND" && !length && i === data.length) {
			const bytes = (width * channels + 1) * height;
			try {
				if (inflateSync(Buffer.concat(chunks), { maxOutputLength: bytes }).length === bytes) {
					return;
				}
			} catch {
				// Reject truncated streams and extra pixels before storing the image.
			}
			break;
		}
	}
	throw refused("badImage");
}
