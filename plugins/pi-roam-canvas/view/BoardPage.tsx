import { nullable, num, obj, uuidv7 } from "@earendil-works/pi-roam/v1";
import { plugin, type ThingViewProps, useAction, usePageSlot } from "@earendil-works/pi-roam/v1/web";
import type { ConnectStatus } from "@nodetool-ai/pi-roam-shared/connect.ts";
import { useCallback, useEffect, useMemo, useState } from "react";
import { type Camera, MAX_ZOOM, MIN_ZOOM } from "../board/geometry.ts";
import { createBoardImages } from "../board/images.ts";
import type { BoardPort, ConnectPort } from "../board/ports.ts";
import type { CanvasKind, MediaKind } from "../contract.ts";
import { Board } from "./Board.tsx";

export const BOARD_READ = ["cards", "canUndo", "canRedo"] as const;
const viewport = plugin("nodetool.canvas").pageSlot<Camera | null>("viewport", {
	initial: null,
	stored: { version: 1, schema: nullable(obj({ x: num(), y: num(), zoom: num({ min: MIN_ZOOM, max: MAX_ZOOM }) })) },
});

function inferMediaKind(mime: string): MediaKind {
	if (mime.startsWith("video/")) {
		return "video";
	}
	if (mime.startsWith("audio/")) {
		return "audio";
	}
	return "image";
}

/** This is the only view adapter that holds live Pi resources or issues RPCs. */
export function BoardPage({ thing, held }: ThingViewProps<typeof CanvasKind, typeof BOARD_READ>) {
	const [camera, saveCamera] = usePageSlot(viewport, thing);
	const { read, edit } = held.can;
	const action = useAction(edit);
	const [dismissed, dismiss] = useState<typeof action>();
	const { overlap } = useAction(read);
	const { overlap: editOverlap } = useAction(edit);
	const [connectStatus, setConnectStatus] = useState<ConnectStatus | null>(null);

	const refreshStatus = useCallback(() => {
		if (!read) {
			setConnectStatus(null);
			return;
		}
		void overlap((ctx) => read.connectStatus({}, ctx)).then((result) => {
			if (result.kind === "done") {
				setConnectStatus(result.value);
			}
		});
	}, [read, overlap]);

	useEffect(() => {
		refreshStatus();
	}, [refreshStatus]);

	const readImage = useCallback(
		async (mediaId: string) => {
			if (!read) {
				return null;
			}
			const result = await overlap((ctx) => read.readMediaUrl({ mediaId, variant: "original" }, ctx));
			if (result.kind === "done") {
				return result.value.url;
			}
			const fallback = await overlap((ctx) => read.readImage({ mediaId }, ctx));
			return fallback.kind === "done" ? fallback.value.src : null;
		},
		[read, overlap],
	);

	const cards = held.data.cards.rows;
	const images = useMemo(() => createBoardImages(readImage), [readImage]);
	useEffect(() => {
		images.retain(new Set(cards.flatMap(({ body }) => (body.kind === "image" ? [body.mediaId] : []))));
	}, [cards, images]);

	const connect: ConnectPort | undefined = useMemo(() => {
		if (!read) {
			return undefined;
		}
		return {
			status: connectStatus,
			refreshStatus,
			listRuns: async (limit) => {
				const res = await overlap((ctx) => read.listRuns(limit !== undefined ? { limit } : {}, ctx));
				return res.kind === "done" ? res.value.runs : [];
			},
			...(edit && {
				uploadMedia: async (file) => {
					const issued = await editOverlap((ctx) => edit.issueUploadUrl({}, ctx));
					if (issued.kind !== "done") {
						return null;
					}
					const response = await fetch(issued.value.url, {
						method: "POST",
						headers: {
							"Content-Type": file.type || "application/octet-stream",
							"X-File-Name": encodeURIComponent(file.name || "upload"),
						},
						body: file,
					});
					if (!response.ok) {
						return null;
					}
					const payload = (await response.json()) as { mediaId?: string; id?: string };
					const mediaId = payload.mediaId ?? payload.id;
					if (!mediaId) {
						return null;
					}
					return { mediaId, mediaKind: inferMediaKind(file.type) };
				},
				listModels: async (mode) => {
					const res = await editOverlap((ctx) => edit.listModels({ mode }, ctx));
					return res.kind === "done" ? res.value.models : [];
				},
				listWorkflows: async () => {
					const res = await editOverlap((ctx) => edit.listWorkflows({}, ctx));
					return res.kind === "done" ? res.value.workflows : [];
				},
				workflowInterface: async (workflowId) => {
					const res = await editOverlap((ctx) => edit.workflowInterface({ workflowId }, ctx));
					return res.kind === "done" ? res.value : null;
				},
				estimateCost: async (args) => {
					const res = await editOverlap((ctx) => edit.estimateCost(args, ctx));
					return res.kind === "done" ? res.value : null;
				},
				preflightWorkflow: async (args) => {
					const res = await editOverlap((ctx) => edit.preflightWorkflow(args, ctx));
					return res.kind === "done" ? res.value : null;
				},
				startGeneration: async (input) => {
					const res = await editOverlap((ctx) => edit.startGeneration(input, ctx));
					return res.kind === "done" ? res.value : null;
				},
				startWorkflowRun: async (input) => {
					const res = await editOverlap((ctx) => edit.startWorkflowRun(input, ctx));
					return res.kind === "done" ? res.value : null;
				},
				proposeRun: async (input) => {
					const res = await editOverlap((ctx) => edit.proposeRun(input, ctx));
					return res.kind === "done" ? res.value : null;
				},
			}),
		};
	}, [read, edit, overlap, editOverlap, connectStatus, refreshStatus]);

	const port: BoardPort = {
		cards,
		canUndo: held.data.canUndo,
		canRedo: held.data.canRedo,
		camera,
		saveCamera,
		connect,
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
