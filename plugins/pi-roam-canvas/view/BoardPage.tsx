import { nullable, num, obj, uuidv7 } from "@earendil-works/pi-roam/v1";
import { plugin, type ThingViewProps, useAction, usePageSlot } from "@earendil-works/pi-roam/v1/web";
import { useCallback, useEffect, useMemo, useState } from "react";
import { type Camera, MAX_ZOOM, MIN_ZOOM } from "../board/geometry.ts";
import { createBoardImages } from "../board/images.ts";
import type { BoardPort } from "../board/ports.ts";
import type { CanvasKind } from "../contract.ts";
import { Board } from "./Board.tsx";

export const BOARD_READ = ["cards", "canUndo", "canRedo"] as const;
const viewport = plugin("nodetool.canvas").pageSlot<Camera | null>("viewport", {
	initial: null,
	stored: { version: 1, schema: nullable(obj({ x: num(), y: num(), zoom: num({ min: MIN_ZOOM, max: MAX_ZOOM }) })) },
});

/** This is the only view adapter that holds live Pi resources or issues RPCs. */
export function BoardPage({ thing, held }: ThingViewProps<typeof CanvasKind, typeof BOARD_READ>) {
	const [camera, saveCamera] = usePageSlot(viewport, thing);
	const { read, edit } = held.can;
	const action = useAction(edit);
	const [dismissed, dismiss] = useState<typeof action>();
	const { overlap } = useAction(read);
	const readImage = useCallback(
		async (mediaId: string) => {
			if (!read) {
				return null;
			}
			const result = await overlap((ctx) => read.readImage({ mediaId }, ctx));
			return result.kind === "done" ? result.value.src : null;
		},
		[read, overlap],
	);

	const cards = held.data.cards.rows;
	const images = useMemo(() => createBoardImages(readImage), [readImage]);
	useEffect(() => {
		images.retain(new Set(cards.flatMap(({ body }) => (body.kind === "image" ? [body.mediaId] : []))));
	}, [cards, images]);

	const port: BoardPort = {
		cards,
		canUndo: held.data.canUndo,
		canRedo: held.data.canRedo,
		camera,
		saveCamera,
		busy: action.pending,
		error: dismissed === action ? undefined : action.error,
		dismissError: () => {
			if (action.error) {
				dismiss(action);
			}
		},
		id: () => uuidv7(),
		readImage: images.read,
		edit:
			edit === undefined
				? undefined
				: {
						apply: async (changes) => (await action.run((ctx) => edit.apply({ changes }, ctx))).kind === "done",
						importImage: async (image) =>
							(await action.run((ctx) => edit.importImage(image, ctx))).kind === "done",
						undo: async () => (await action.run((ctx) => edit.undo({}, ctx))).kind === "done",
						redo: async () => (await action.run((ctx) => edit.redo({}, ctx))).kind === "done",
					},
	};
	return <Board key={thing + (edit ? "-edit" : "-read")} port={port} />;
}
