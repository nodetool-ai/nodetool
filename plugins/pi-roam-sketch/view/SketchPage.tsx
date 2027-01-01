import { uuidv7 } from "@earendil-works/pi-roam/v1";
import { type ThingViewProps, useAction } from "@earendil-works/pi-roam/v1/web";
import type { ConnectStatus } from "@nodetool-ai/pi-roam-shared/connect.ts";
import { useEffect, useEffectEvent, useState } from "react";
import type { Paper, SketchKind } from "../contract.ts";
import type { SketchConnectPort, SketchPort } from "./ports.ts";
import { Sketch } from "./Sketch.tsx";

export const SKETCH_READ = ["paper", "strokes", "canUndo", "canRedo"] as const;

export function SketchPage({ thing, held }: ThingViewProps<typeof SketchKind, typeof SKETCH_READ>) {
	const { read, edit } = held.can;
	const writer = useAction(edit);
	const reader = useAction(read);
	const [dismissed, dismiss] = useState<typeof writer>();
	const [connectStatus, setConnectStatus] = useState<ConnectStatus | null>(null);
	const paper = held.data.paper;

	const fetchConnectStatus = useEffectEvent(() =>
		read ? reader.overlap((ctx) => read.connectStatus({}, ctx)) : Promise.resolve(null),
	);

	useEffect(() => {
		if (!read) {
			setConnectStatus(null);
			return;
		}
		let active = true;
		void fetchConnectStatus().then((result) => {
			if (active && result?.kind === "done") {
				setConnectStatus(result.value);
			}
		});
		return () => {
			active = false;
		};
	}, [read]);

	const saved = (result: { kind: "done"; value: Paper } | { kind: "failed" | "busy" }) =>
		result.kind === "done" ? result.value : undefined;

	const connect: SketchConnectPort | undefined = edit
		? {
				status: connectStatus,
				issueUploadUrl: async () => {
					const result = await writer.overlap((ctx) => edit.issueUploadUrl({ lasts: "once" }, ctx));
					return result.kind === "done" ? result.value : undefined;
				},
				listModels: async (mode) => {
					const result = await writer.overlap((ctx) => edit.listModels({ mode }, ctx));
					return result.kind === "done" ? result.value.models : [];
				},
				estimateCost: async (args) => {
					const result = await writer.overlap((ctx) => edit.estimateCost(args, ctx));
					return result.kind === "done" ? result.value : undefined;
				},
				generateLayer: async (input) => {
					const result = await writer.run((ctx) => edit.generateLayer(input, ctx));
					return result.kind === "done" ? result.value : undefined;
				},
				listRuns: async (limit) => {
					if (!read) {
						return [];
					}
					const result = await reader.overlap((ctx) => read.listRuns({ limit }, ctx));
					return result.kind === "done" ? result.value.runs : [];
				},
			}
		: undefined;

	const port: SketchPort = {
		paper,
		strokes: held.data.strokes.rows,
		canUndo: held.data.canUndo,
		canRedo: held.data.canRedo,
		busy: writer.pending,
		error: dismissed === writer ? undefined : writer.error,
		dismiss: () => dismiss(writer),
		readImage: async (layer) => {
			if (!read) {
				return null;
			}
			const result = await reader.overlap((ctx) => read.readImage({ layer }, ctx));
			return result.kind === "done" ? result.value.src : null;
		},
		connect,
		edit: edit
			? {
					id: () => uuidv7(),
					draw: async (stroke) => (await writer.overlap((ctx) => edit.draw(stroke, ctx))).kind === "done",
					apply: async (change, expectedRevision) =>
						saved(await writer.run((ctx) => edit.apply({ change, expectedRevision }, ctx))),
					importImage: async (image) => saved(await writer.run((ctx) => edit.importImage(image, ctx))),
					history: async (direction) =>
						saved(await writer.run((ctx) => edit[direction]({ expectedRevision: paper.revision }, ctx))),
				}
			: undefined,
	};
	return <Sketch key={`${thing}-${edit ? "edit" : "read"}`} port={port} />;
}
