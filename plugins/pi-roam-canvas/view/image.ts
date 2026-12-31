import { imageSize } from "../board/geometry.ts";
import { MAX_IMAGE_BYTES, MAX_IMAGE_PIXELS } from "../contract.ts";

const FORMATS = new Set(["image/png", "image/jpeg", "image/webp"]);
const MAX_FILE_BYTES = 32 * 1024 * 1024;
const MAX_INPUT_PIXELS = 48_000_000;

type ImportedImage =
	| { readonly error: "badFile" | "tooBig" }
	| { readonly src: string; readonly width: number; readonly height: number; readonly alt: string };

function readDataUrl(file: File): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onerror = () => reject(reader.error);
		reader.onload = () => resolve(String(reader.result));
		reader.readAsDataURL(file);
	});
}

/** Keep small originals intact. Larger files become display-sized board references. */
export async function importReference(file: File): Promise<ImportedImage> {
	if (!FORMATS.has(file.type)) {
		return { error: "badFile" };
	}
	if (file.size > MAX_FILE_BYTES) {
		return { error: "tooBig" };
	}
	try {
		const bitmap = await createImageBitmap(file);
		try {
			if (bitmap.width * bitmap.height > MAX_INPUT_PIXELS) {
				return { error: "tooBig" };
			}
			const size = imageSize(bitmap);
			const alt = file.name;
			if (file.size <= MAX_IMAGE_BYTES && bitmap.width * bitmap.height <= MAX_IMAGE_PIXELS) {
				return { ...size, src: await readDataUrl(file), alt };
			}
			const canvas = document.createElement("canvas");
			const ctx = canvas.getContext("2d");
			if (!ctx) {
				return { error: "badFile" };
			}
			for (const maxEdge of [1600, 1200, 800, 540]) {
				const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
				canvas.width = Math.max(1, Math.round(bitmap.width * scale));
				canvas.height = Math.max(1, Math.round(bitmap.height * scale));
				ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
				const src = canvas.toDataURL("image/webp", 0.86);
				if (src.length <= Math.floor(MAX_IMAGE_BYTES / 3) * 4) {
					return { ...size, alt, src };
				}
			}
			return { error: "tooBig" };
		} finally {
			bitmap.close();
		}
	} catch {
		return { error: "badFile" };
	}
}
