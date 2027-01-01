import { useEffect, useEffectEvent, useState } from "react";
import { HEIGHT, MAX_IMAGE_BYTES, MAX_NAME, WIDTH } from "../contract.ts";
import type { SketchPort } from "./ports.ts";

const MAX_UPLOAD = 16 * 1024 * 1024;
const MAX_PIXELS = 24 * 1024 * 1024;

export async function encodeImage(file: File, signal: AbortSignal) {
	if (file.size > MAX_UPLOAD || !["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
		return null;
	}
	const bitmap = await createImageBitmap(file);
	try {
		signal.throwIfAborted();
		if (!bitmap.width || !bitmap.height || bitmap.width * bitmap.height > MAX_PIXELS) {
			return null;
		}
		const canvas = document.createElement("canvas");
		const ctx = canvas.getContext("2d");
		if (!ctx) {
			return null;
		}
		let factor = Math.min(1, WIDTH / bitmap.width, HEIGHT / bitmap.height);
		for (let i = 0; i < 8; i++) {
			canvas.width = Math.max(1, Math.round(bitmap.width * factor));
			canvas.height = Math.max(1, Math.round(bitmap.height * factor));
			ctx.imageSmoothingQuality = "high";
			ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
			const src = canvas.toDataURL("image/png");
			if (src.startsWith("data:image/png;base64,") && src.length <= 22 + 4 * Math.floor(MAX_IMAGE_BYTES / 3)) {
				return { src, name: Array.from(file.name.trim()).slice(0, MAX_NAME).join("") };
			}
			factor *= 0.75;
		}
		return null;
	} finally {
		bitmap.close();
	}
}

function decode(src: string, signal: AbortSignal) {
	const image = new Image();
	image.src = src;
	return image.decode().then(() => {
		signal.throwIfAborted();
		return image;
	});
}

export function useReferences(port: SketchPort) {
	const ids = port.paper.layers
		.filter((layer) => layer.image && layer.visible)
		.map((layer) => layer.id)
		.sort((a, b) => a - b)
		.join(",");
	const [images, setImages] = useState(new Map<number, HTMLImageElement>());
	const [failed, setFailed] = useState(false);
	const [attempt, setAttempt] = useState(0);
	const request = ids ? `${ids}-${attempt}` : "";
	const load = useEffectEvent(async (signal: AbortSignal) => {
		const next = new Map<number, HTMLImageElement>();
		const layers = port.paper.layers.filter((layer) => layer.image && layer.visible);
		await Promise.all(
			layers.map(async ({ id }) => {
				const existing = images.get(id);
				if (existing) {
					next.set(id, existing);
					return;
				}
				const src = await port.readImage(id);
				signal.throwIfAborted();
				if (src) {
					next.set(id, await decode(src, signal));
				}
			}),
		);
		if (!signal.aborted) {
			setImages(next);
			setFailed(next.size !== layers.length);
		}
	});
	useEffect(() => {
		const controller = new AbortController();
		if (!request) {
			setImages(new Map());
			setFailed(false);
			return;
		}
		setFailed(false);
		void load(controller.signal).catch(() => {
			if (!controller.signal.aborted) {
				setFailed(true);
			}
		});
		return () => controller.abort();
	}, [request]);
	const ready = port.paper.layers.every((layer) => !layer.visible || !layer.image || images.has(layer.id));
	return { images, failed, ready, retry: () => setAttempt((n) => n + 1) };
}

export function downloadPng(canvas: HTMLCanvasElement) {
	const link = document.createElement("a");
	link.download = "sketch.png";
	link.href = canvas.toDataURL("image/png");
	link.click();
}

export function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
	return new Promise((resolve) => {
		canvas.toBlob((blob) => resolve(blob), "image/png");
	});
}

export async function uploadToNodeTool(
	url: string,
	body: Blob,
	filename: string,
	contentType: string,
	signal?: AbortSignal,
): Promise<{ mediaId: string } | null> {
	const response = await fetch(url, {
		method: "POST",
		headers: {
			"content-type": contentType || "application/octet-stream",
			"x-nodetool-filename": filename,
		},
		body,
		signal,
	});
	if (!response.ok) {
		return null;
	}
	const payload = (await response.json()) as { mediaId?: unknown };
	return typeof payload.mediaId === "string" && payload.mediaId.length > 0 ? { mediaId: payload.mediaId } : null;
}
