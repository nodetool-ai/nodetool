import { useLayoutEffect, useRef, useState } from "react";
import { createCard } from "../board/changes.ts";
import { type Position, placeCard } from "../board/geometry.ts";
import type { BoardPort } from "../board/ports.ts";
import { importReference } from "./image.ts";
import type { Viewport } from "./useViewport.ts";

type ImageProblem = "badFile" | "tooBig" | "importBusy";

export function useImageImport(opts: {
	port: BoardPort;
	viewport: Viewport;
	problem(error: ImageProblem | null): void;
	imported(id: string): void;
}) {
	const imageInput = useRef<HTMLInputElement>(null);
	const [loading, setLoading] = useState(false);
	const importing = useRef(false);
	const latest = useRef<typeof opts | null>(null);

	// A new board or a revoked grant unmounts the view. Decode may finish later.
	useLayoutEffect(() => {
		latest.current = opts;
		return () => {
			latest.current = null;
		};
	});

	async function addImage(file: File, at?: Position) {
		if (!opts.port.edit) {
			return;
		}
		if (importing.current || opts.port.busy) {
			opts.problem("importBusy");
			return;
		}
		importing.current = true;
		setLoading(true);
		opts.problem(null);
		try {
			if (opts.port.connect?.status?.online && opts.port.connect.uploadMedia) {
				const uploaded = await opts.port.connect.uploadMedia(file);
				const current = latest.current;
				if (!current?.port.edit) {
					return;
				}
				if (uploaded) {
					const { port, viewport } = current;
					const size = uploaded.mediaKind === "audio" ? { width: 320, height: 120 } : { width: 360, height: 270 };
					const box = placeCard(at ?? viewport.middle(), size, port.cards);
					const id = port.id();
					const ok = await current.port.edit.apply([
						createCard(id, {
							...box,
							color: "neutral",
							body: {
								kind: "image",
								mediaId: uploaded.mediaId,
								alt: file.name || uploaded.mediaKind,
								storage: "nodetool",
								mediaKind: uploaded.mediaKind,
							},
						}),
					]);
					if (ok) {
						latest.current?.imported(id);
						latest.current?.viewport.reveal(box);
					}
					return;
				}
			}
			const image = await importReference(file);
			const current = latest.current;
			if (!current?.port.edit) {
				return;
			}
			if ("error" in image) {
				current.problem(image.error);
				return;
			}
			const { port, viewport } = current;
			const box = placeCard(at ?? viewport.middle(), { width: image.width, height: image.height }, port.cards);
			const id = port.id();
			if (await current.port.edit.importImage({ id, src: image.src, alt: image.alt, color: "neutral", ...box })) {
				latest.current?.imported(id);
				latest.current?.viewport.reveal(box);
			}
		} finally {
			importing.current = false;
			if (latest.current) {
				setLoading(false);
			}
		}
	}
	return { imageInput, loading, addImage };
}
