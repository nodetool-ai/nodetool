import { uuidv7 } from "@earendil-works/pi-roam/v1";
import { type ThingViewProps, useAction, useNames, useThings } from "@earendil-works/pi-roam/v1/web";
import type { ConnectStatus } from "@nodetool-ai/pi-roam-shared/connect.ts";
import { useCallback, useEffect, useState } from "react";
import { MEDIA_CHUNK_BYTES, TimelineKind } from "../contract.ts";
import { asTimeline } from "../sequence/export.ts";
import type { TimelinePort } from "../sequence/ports.ts";
import { Timeline } from "./Timeline.tsx";

export const TIMELINE_READ = ["sequence", "canUndo", "canRedo"] as const;

const OFFLINE_STATUS: ConnectStatus = {
	configured: false,
	online: false,
	connectionId: null,
	serverVersion: null,
	minVersion: "0.0.0",
	versionTooOld: false,
	paidRunsEnabled: false,
	dailyBudgetUsd: null,
	spentTodayUsd: 0,
	reservedTodayUsd: 0,
	budgetRemainingUsd: null,
	autoApproveCapUsd: null,
	lastCheckedAt: null,
	lastError: null,
};

async function uploadToSignedUrl(
	url: string,
	body: Blob,
	contentType: string,
	filename: string,
): Promise<{ mediaId: string; size?: number }> {
	const res = await fetch(url, {
		method: "POST",
		headers: {
			"Content-Type": contentType || "application/octet-stream",
			"X-NodeTool-Filename": filename,
		},
		body,
	});
	if (!res.ok) {
		throw new Error(`Upload failed (${res.status})`);
	}
	const payload = (await res.json()) as { mediaId?: string; size?: number };
	if (!payload.mediaId) {
		throw new Error("Upload did not return a mediaId");
	}
	return { mediaId: payload.mediaId, size: payload.size };
}

export function TimelinePage({ workspace, thing, held }: ThingViewProps<typeof TimelineKind, typeof TIMELINE_READ>) {
	const { read, edit } = held.can;
	const listed = useThings(workspace, { kind: TimelineKind });
	const name = listed.kind === "ready" ? listed.rows.find((row) => row.thing === thing)?.name : undefined;
	const action = useAction(edit);
	const [dismissed, dismiss] = useState<typeof action>();
	const { overlap } = useAction(read);
	const [connectStatus, setConnectStatus] = useState<ConnectStatus>(OFFLINE_STATUS);

	useEffect(() => {
		if (!read) {
			setConnectStatus(OFFLINE_STATUS);
			return;
		}
		let active = true;
		void overlap((ctx) => read.connectStatus({}, ctx)).then((result) => {
			if (active && result.kind === "done") {
				setConnectStatus(result.value);
			}
		});
		return () => {
			active = false;
		};
	}, [read, overlap]);

	const readMedia = useCallback(
		async (mediaId: string): Promise<Blob | null> => {
			if (!read) {
				return null;
			}
			const parts: Uint8Array<ArrayBuffer>[] = [];
			let mime = "";
			let offset = 0;
			let total = Number.POSITIVE_INFINITY;
			while (offset < total) {
				const result = await overlap((ctx) => read.readMedia({ mediaId, offset, length: MEDIA_CHUNK_BYTES }, ctx));
				if (result.kind !== "done") {
					return null;
				}
				const chunk = new Uint8Array(result.value.data);
				mime = result.value.mime;
				parts.push(chunk);
				offset += chunk.byteLength;
				total = result.value.totalBytes ?? offset;
				if (chunk.byteLength === 0) {
					break;
				}
			}
			return new Blob(parts, { type: mime });
		},
		[read, overlap],
	);

	const resolveMediaUrl = useCallback(
		async (mediaId: string): Promise<string | null> => {
			if (!read) {
				return null;
			}
			const result = await overlap((ctx) => read.issueMediaUrl({ mediaId, variant: "original" }, ctx));
			return result.kind === "done" ? result.value.url : null;
		},
		[read, overlap],
	);

	const { sequence, canUndo, canRedo } = held.data;
	const port: TimelinePort = {
		name: useNames().thing(TimelineKind.name, name),
		sequence,
		canUndo,
		canRedo,
		busy: action.pending,
		error: action === dismissed ? undefined : action.error,
		dismiss: () => dismiss(action),
		id: () => uuidv7().replaceAll("-", ""),
		readMedia,
		resolveMediaUrl,
		connect: edit
			? {
					status: connectStatus,
					importNodeToolMedia: async (file) => {
						const result = await action.run(async (ctx) => {
							const { url } = await edit.issueUploadUrl({}, ctx);
							const uploaded = await uploadToSignedUrl(url, file.blob, file.mime, file.name);
							return edit.importNodeToolMedia(
								{
									expectedRevision: file.expectedRevision,
									id: file.id,
									trackId: file.trackId,
									startMs: file.startMs,
									durationMs: file.durationMs,
									name: file.name,
									kind: file.kind,
									assetRef: uploaded.mediaId,
									byteLength: uploaded.size ?? file.blob.size,
								},
								ctx,
							);
						});
						return result.kind === "done";
					},
					insertGeneratedClip: async (file) =>
						(await action.run((ctx) => edit.importNodeToolMedia(file, ctx))).kind === "done",
					listModels: async (mode) => {
						const result = await overlap((ctx) => edit.listModels({ mode }, ctx));
						return result.kind === "done" ? result.value.models : [];
					},
					estimateCost: async (args) => {
						const result = await overlap((ctx) => edit.estimateCost(args, ctx));
						return result.kind === "done" ? result.value : null;
					},
					generateClip: async (args) => {
						const result = await action.run((ctx) => edit.generateClip(args, ctx));
						return result.kind === "done" ? result.value : null;
					},
					listRuns: async (limit) => {
						if (!read) {
							return [];
						}
						const result = await overlap((ctx) => read.listRuns({ limit }, ctx));
						return result.kind === "done" ? result.value.runs : [];
					},
					sendToNodeTool: async (title) => {
						const result = await action.run(async (ctx) => {
							const { projectId } = await edit.ensureProject({ name: title }, ctx);
							const assetMap = new Map<string, string>();
							let uploadedLocalClips = 0;
							for (const clip of sequence.clips) {
								if (clip.body.kind === "text" || clip.body.storage === "nodetool") {
									continue;
								}
								if (assetMap.has(clip.body.mediaId)) {
									continue;
								}
								const blob = await readMedia(clip.body.mediaId);
								if (!blob) {
									continue;
								}
								const { url } = await edit.issueUploadUrl({}, ctx);
								const uploaded = await uploadToSignedUrl(
									url,
									blob,
									blob.type || "application/octet-stream",
									clip.body.name,
								);
								assetMap.set(clip.body.mediaId, uploaded.mediaId);
								uploadedLocalClips++;
							}
							const payload = JSON.stringify(asTimeline(sequence, title, assetMap), null, 2);
							const { url } = await edit.issueUploadUrl({}, ctx);
							const filename = `${title.replace(/[^\p{L}\p{N}._ -]/gu, "_")}.timeline.json`;
							const uploaded = await uploadToSignedUrl(
								url,
								new Blob([payload], { type: "application/json" }),
								"application/json",
								filename,
							);
							return { projectId, mediaId: uploaded.mediaId, uploadedLocalClips };
						});
						return result.kind === "done" ? result.value : null;
					},
				}
			: undefined,
		edit: edit
			? {
					apply: async (expectedRevision, edits) =>
						(await action.run((ctx) => edit.apply({ expectedRevision, edits }, ctx))).kind === "done",
					importMedia: async (file) => {
						const { data, ...meta } = file;
						if (data.byteLength <= MEDIA_CHUNK_BYTES) {
							return (await action.run((ctx) => edit.importMedia(file, ctx))).kind === "done";
						}
						const uploadId = uuidv7().replaceAll("-", "");
						const total = Math.ceil(data.byteLength / MEDIA_CHUNK_BYTES);
						const result = await action.run(async (ctx) => {
							for (let index = 0; index < total; index++) {
								const start = index * MEDIA_CHUNK_BYTES;
								const chunk = data.subarray(start, Math.min(data.byteLength, start + MEDIA_CHUNK_BYTES));
								await edit.uploadMediaChunk({ uploadId, index, total, data: chunk }, ctx);
							}
							return edit.importMedia({ ...meta, uploadId }, ctx);
						});
						return result.kind === "done";
					},
					step: async (direction) =>
						(await action.run((ctx) => edit[direction]({ expectedRevision: sequence.revision }, ctx))).kind ===
						"done",
				}
			: undefined,
	};
	return <Timeline key={`${thing}-${edit ? "edit" : "read"}`} port={port} />;
}
