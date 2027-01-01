// Streaming HTTP routes and NodeTool client/project helpers for `nodetool.connect`:
// - `GET /x/nodetool.connect/media/:workspace/:thing/:media/:variant`
//   (signed SignIns.urlToken, abortWhenLost mid-stream revocation, Range 206/416, ETag refresh,
//    deleted-asset detection, thumb_url preview with get_url fallback)
// - `POST /x/nodetool.connect/upload/:workspace/:thing`
//   (signed SignIns.urlToken, up to 2 GiB streaming upload, workspace project ensure,
//    atomic media commit, orphan deleteAsset cleanup on failed commit)

import {
	BACKGROUND_CONTEXT,
	type Context,
	contribute,
	type FacetHost,
	invalid,
	type JsonValue,
	type PiRoamPrincipal,
	type Reference,
	reportError,
	uuidv7,
	type WorkspaceId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { abortWhenLost, Http, type HttpRequest, type HttpResponse, Things } from "@earendil-works/pi-roam/v1/server";
import { Secrets, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import type { SignIns, UrlTokenLasts } from "@earendil-works/pi-roam/v1/server/sign-in";
import type { ConnectMediaVariant } from "@nodetool-ai/pi-roam-shared/connect.ts";
import { type ConnectionId, ConnectionKind, DEFAULT_NODETOOL_ORIGIN, UPLOAD_BYTES_MAX } from "../contract.ts";
import {
	createNodeToolClient,
	type NodeToolClient,
	NodeToolError,
	type NodeToolStorageResponse,
} from "../nodetool/index.ts";
import { connectPlugin } from "../plugin.ts";
import { decodeStoredToken } from "./auth.ts";
import { isOfflineError, normalizeEtag, parseNodeToolOrigin } from "./origin.ts";
import { ConnectStore, mediaKey, type StoredConnectionRow, type StoredMediaRow } from "./store.ts";

/** Base path for media byte delivery (`/x/nodetool.connect/media`). */
export const MEDIA_PATH = connectPlugin.route("media");

/** Base path for media upload (`/x/nodetool.connect/upload`). */
export const UPLOAD_PATH = connectPlugin.route("upload");

/** Path portion of the media route (matching `SignIns.urlToken`). */
export function mediaPath(workspace: WorkspaceId, thing: string, media: string, variant: ConnectMediaVariant): string {
	return `${MEDIA_PATH}/${workspace}/${thing}/${media}/${variant}`;
}

/** Path portion of the upload route (matching `SignIns.urlToken`). */
export function uploadPath(workspace: WorkspaceId, thing: string): string {
	return `${UPLOAD_PATH}/${workspace}/${thing}`;
}

/** Resolves the effective `ConnectionId` and stored row for a workspace (via `inEffectAt` or fallback). */
export async function resolveEffectiveConnection(
	store: Reference<typeof ConnectStore>,
	things: Reference<typeof Things> | null,
	ctx: Context,
	workspace: WorkspaceId,
): Promise<{ connectionId: ConnectionId; row: StoredConnectionRow } | null> {
	if (things) {
		try {
			const effective = await (
				things as unknown as {
					inEffectAt?: (
						args: { workspace: WorkspaceId; kind: string },
						ctx: Context,
					) => Promise<{ thing?: string } | null>;
				}
			).inEffectAt?.({ workspace, kind: ConnectionKind.name }, ctx);
			if (effective?.thing) {
				const connId = effective.thing as ConnectionId;
				const row = await store.getConnection({ connection: connId }, ctx);
				if (row) {
					return { connectionId: connId, row };
				}
				const fallbackRow: StoredConnectionRow = {
					connection: connId,
					baseUrl: DEFAULT_NODETOOL_ORIGIN,
					tokenHandle: "",
					dailyBudgetUsd: null,
					autoApproveCapUsd: null,
					lastCheckedAt: null,
					lastOnline: false,
					lastVersion: null,
					lastError: null,
					updatedAt: 0,
				};
				return { connectionId: connId, row: fallbackRow };
			}
		} catch {
			// Fall through to stored connections lookup if Things is unavailable.
		}
	}
	const all = await store.listConnections({}, ctx);
	const first = all[0];
	return first ? { connectionId: first.connection, row: first } : null;
}

/** Runs `fn` with a server-side `NodeToolClient` using the connection's decrypted secret token (if set). */
export async function withNodeToolClient<T>(
	secrets: Reference<typeof Secrets>,
	ctx: Context,
	row: StoredConnectionRow,
	fn: (client: NodeToolClient) => Promise<T>,
): Promise<T> {
	const baseUrl = parseNodeToolOrigin(row.baseUrl || DEFAULT_NODETOOL_ORIGIN);
	if (!row.tokenHandle) {
		const client = createNodeToolClient({ baseUrl });
		return fn(client);
	}
	return withSecret(
		secrets,
		{ thing: row.connection, token: row.tokenHandle },
		async (bytes) => {
			const token = decodeStoredToken(bytes);
			const client = createNodeToolClient({ baseUrl, token });
			return fn(client);
		},
		ctx,
	);
}

/** Ensures one NodeTool project exists for the given Pi workspace. */
export async function ensureWorkspaceProject(
	store: Reference<typeof ConnectStore>,
	secrets: Reference<typeof Secrets>,
	ctx: Context,
	row: StoredConnectionRow,
	workspace: WorkspaceId,
	name?: string,
): Promise<{ projectId: string; created: boolean }> {
	const cached = await store.getWorkspaceProject({ workspace }, ctx);
	if (cached) {
		return { projectId: cached.projectId, created: false };
	}
	const projectId = `pi-ws-${workspace}`;
	const projectName = name?.trim() || `Pi Workspace ${workspace}`;
	await withNodeToolClient(secrets, ctx, row, (client) =>
		client.ensureProject(projectId, projectName, "workspace", ctx.abortSignal),
	);
	await store.setWorkspaceProject({ workspace, projectId, name: projectName }, ctx);
	return { projectId, created: true };
}

/** Issues a signed Pi URL for `GET /x/nodetool.connect/media/...`. */
export async function issueSignedMediaUrl(
	signIns: Reference<typeof SignIns>,
	principal: PiRoamPrincipal,
	workspace: WorkspaceId,
	thing: string,
	media: string,
	variant: ConnectMediaVariant,
	lasts: UrlTokenLasts = "hour",
	ctx: Context = BACKGROUND_CONTEXT,
): Promise<{ url: string; expiresAt: number }> {
	const path = mediaPath(workspace, thing, media, variant);
	const { token, expiresAt } = await (
		signIns as unknown as {
			urlToken: (
				args: { principal: PiRoamPrincipal; path: string; lasts: UrlTokenLasts },
				ctx: Context,
			) => Promise<{ token: string; expiresAt: number }>;
		}
	).urlToken({ principal, path, lasts }, ctx);
	return { url: `${path}?token=${encodeURIComponent(token)}`, expiresAt };
}

/** Issues a signed Pi URL for `POST /x/nodetool.connect/upload/...`. */
export async function issueSignedUploadUrl(
	signIns: Reference<typeof SignIns>,
	principal: PiRoamPrincipal,
	workspace: WorkspaceId,
	thing: string,
	lasts: UrlTokenLasts = "hour",
	ctx: Context = BACKGROUND_CONTEXT,
): Promise<{ url: string; expiresAt: number }> {
	const path = uploadPath(workspace, thing);
	const { token, expiresAt } = await (
		signIns as unknown as {
			urlToken: (
				args: { principal: PiRoamPrincipal; path: string; lasts: UrlTokenLasts },
				ctx: Context,
			) => Promise<{ token: string; expiresAt: number }>;
		}
	).urlToken({ principal, path, lasts }, ctx);
	return { url: `${path}?token=${encodeURIComponent(token)}`, expiresAt };
}

function buildStorageResponseHeaders(
	res: NodeToolStorageResponse,
	fallbackContentType: string,
): Record<string, string> {
	const headers: Record<string, string> = {
		"content-type": res.contentType || fallbackContentType || "application/octet-stream",
		"cache-control": "private, no-cache",
		"accept-ranges": res.acceptRanges || "bytes",
	};
	if (res.etag) headers.etag = res.etag;
	if (res.contentLength !== null) headers["content-length"] = String(res.contentLength);
	if (res.contentRange) headers["content-range"] = res.contentRange;
	return headers;
}

async function readBoundedIterable(
	iterable: AsyncIterable<Uint8Array>,
	maxBytes: number,
	signal?: AbortSignal,
): Promise<Uint8Array> {
	const chunks: Uint8Array[] = [];
	let total = 0;
	for await (const chunk of iterable) {
		if (signal?.aborted) {
			throw new Error("Upload aborted");
		}
		if (chunk.byteLength === 0) continue;
		total += chunk.byteLength;
		if (total > maxBytes) {
			throw invalid("args", `Upload exceeds maximum size of ${maxBytes} bytes`);
		}
		chunks.push(chunk);
	}
	const out = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return out;
}

export function serveMediaRoutes(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, connectPlugin.id("http-routes"), (self) => {
		const store = self.get(ConnectStore, {});
		const secrets = self.get(Secrets, {});
		const things = self.get(Things, {});

		self.contribute(Http, {
			routes: {
				[`GET ${MEDIA_PATH}/:workspace/:thing/:media/:variant`]: {
					handler: async (req: HttpRequest, ctx: Context): Promise<HttpResponse> => {
						const workspace = req.params.workspace as WorkspaceId | undefined;
						const thing = req.params.thing;
						const mediaId = req.params.media;
						const variant = req.params.variant as ConnectMediaVariant | undefined;

						if (!workspace || !thing || !mediaId || (variant !== "preview" && variant !== "original")) {
							return { kind: "error", status: 400, message: "Invalid media route parameters" };
						}

						const media = await store.getMedia({ workspace, thing, mediaId }, ctx);
						if (!media) {
							return { kind: "error", status: 404, message: "Media not found" };
						}
						if (media.deleted) {
							return { kind: "error", status: 410, message: "Media asset was deleted in NodeTool" };
						}

						const resolved = await resolveEffectiveConnection(store, things, ctx, workspace);
						if (!resolved) {
							return { kind: "error", status: 503, message: "NodeTool connection is not configured" };
						}

						const range = req.headers.get("range") ?? undefined;
						const ifNoneMatch = req.headers.get("if-none-match") ?? undefined;
						const ifRange = req.headers.get("if-range") ?? undefined;

						const lost = new AbortController();
						const ref = self.get(ConnectionKind.contract, { workspace, thing: resolved.connectionId });
						abortWhenLost(ref, "status", lost, ctx);
						const combinedSignal = ctx.abortSignal
							? AbortSignal.any([ctx.abortSignal, lost.signal])
							: lost.signal;
						const streamCtx = withAbortSignal(combinedSignal, ctx);

						try {
							return await withNodeToolClient(secrets, streamCtx, resolved.row, async (client) => {
								let targetUrl = variant === "preview" ? (media.thumbUrl ?? media.getUrl) : media.getUrl;
								if (!targetUrl) {
									try {
										const asset = await client.getAsset(
											media.assetId,
											{ includeEtag: true },
											streamCtx.abortSignal,
										);
										targetUrl = variant === "preview" ? (asset.thumb_url ?? asset.get_url) : asset.get_url;
										await store.updateMediaCache(
											{
												workspace,
												thing,
												mediaId,
												etag: normalizeEtag(asset.etag),
												thumbUrl: asset.thumb_url,
												getUrl: asset.get_url,
											},
											streamCtx,
										);
									} catch (err) {
										if (err instanceof NodeToolError && err.status === 404) {
											await store.updateMediaCache({ workspace, thing, mediaId, deleted: true }, streamCtx);
											return { kind: "error", status: 410, message: "Media asset was deleted in NodeTool" };
										}
										throw err;
									}
								}
								if (!targetUrl) {
									return { kind: "error", status: 404, message: "Media storage URL unavailable" };
								}

								let upstream = await client.fetchStorage(targetUrl, {
									range,
									ifNoneMatch,
									ifRange,
									signal: streamCtx.abortSignal,
								});

								if (
									variant === "preview" &&
									upstream.status === 404 &&
									media.getUrl &&
									targetUrl !== media.getUrl
								) {
									upstream = await client.fetchStorage(media.getUrl, {
										range,
										ifNoneMatch,
										ifRange,
										signal: streamCtx.abortSignal,
									});
								}

								if (upstream.status === 404) {
									await store.updateMediaCache({ workspace, thing, mediaId, deleted: true }, streamCtx);
									return { kind: "error", status: 410, message: "Media asset was deleted in NodeTool" };
								}

								const refreshedEtag = normalizeEtag(upstream.etag);
								if (refreshedEtag && refreshedEtag !== media.etag) {
									await store.updateMediaCache({ workspace, thing, mediaId, etag: refreshedEtag }, streamCtx);
								}

								const headers = buildStorageResponseHeaders(upstream, media.contentType);
								const mime = headers["content-type"] ?? "application/octet-stream";
								if (upstream.status === 304 || upstream.status === 416) {
									return {
										kind: "bytes",
										mime,
										size: 0,
										headers,
										read: async () => new Uint8Array(0),
										ranges: true,
									};
								}

								const bytes = await upstream.bytes();
								return {
									kind: "bytes",
									mime,
									size: bytes.byteLength,
									headers,
									read: async (offset, length) => bytes.subarray(offset, offset + length),
									ranges: true,
								};
							});
						} catch (error) {
							if (lost.signal.aborted && ctx.abortSignal?.aborted !== true) {
								return { kind: "error", status: 403, message: "Access revoked" };
							}
							if (isOfflineError(error)) {
								return { kind: "error", status: 503, message: "NodeTool server is unreachable" };
							}
							reportError("nodetool.connect: media route error", error, BACKGROUND_CONTEXT);
							return {
								kind: "error",
								status: 502,
								message: error instanceof Error ? error.message : "Upstream media error",
							};
						} finally {
							lost.abort();
							ref.release();
						}
					},
				},
				[`POST ${UPLOAD_PATH}/:workspace/:thing`]: {
					handler: async (req: HttpRequest, ctx: Context): Promise<HttpResponse> => {
						const workspace = req.params.workspace as WorkspaceId | undefined;
						const thing = req.params.thing;

						if (!workspace || !thing) {
							return { kind: "error", status: 400, message: "Invalid upload route parameters" };
						}

						const contentLengthHeader = req.headers.get("content-length");
						if (contentLengthHeader) {
							const declared = Number.parseInt(contentLengthHeader, 10);
							if (Number.isFinite(declared) && declared > UPLOAD_BYTES_MAX) {
								return {
									kind: "error",
									status: 413,
									message: `Upload exceeds maximum size of ${UPLOAD_BYTES_MAX} bytes`,
								};
							}
						}

						const resolved = await resolveEffectiveConnection(store, things, ctx, workspace);
						if (!resolved) {
							return { kind: "error", status: 503, message: "NodeTool connection is not configured" };
						}

						const contentType =
							req.headers.get("content-type")?.split(";")[0]?.trim() || "application/octet-stream";
						const rawName = req.headers.get("x-nodetool-filename") || req.query.get("name") || "upload.bin";
						const name = rawName.trim().slice(0, 255) || "upload.bin";

						let bytes: Uint8Array;
						try {
							bytes = await readBoundedIterable(req.body(UPLOAD_BYTES_MAX), UPLOAD_BYTES_MAX, ctx.abortSignal);
						} catch (error) {
							const msg = error instanceof Error ? error.message : "Invalid upload body";
							return { kind: "error", status: msg.includes("exceeds maximum") ? 413 : 400, message: msg };
						}

						try {
							const { projectId } = await ensureWorkspaceProject(store, secrets, ctx, resolved.row, workspace);
							return await withNodeToolClient(secrets, ctx, resolved.row, async (client) => {
								const asset = await client.uploadAsset(
									{
										data: bytes,
										name,
										contentType,
										projectId,
									},
									ctx.abortSignal,
								);
								const mediaId = uuidv7();
								const row: StoredMediaRow = {
									key: mediaKey(workspace, thing, mediaId),
									workspace,
									thing,
									mediaId,
									assetId: asset.id,
									contentType: asset.content_type || contentType,
									name: asset.name || name,
									size: asset.size ?? bytes.byteLength,
									width: asset.width ?? null,
									height: asset.height ?? null,
									duration: asset.duration ?? null,
									etag: normalizeEtag(asset.etag),
									thumbUrl: asset.thumb_url ?? null,
									getUrl: asset.get_url ?? null,
									deleted: false,
									createdAt: Date.now(),
								};
								try {
									await store.putMedia(row, ctx);
								} catch (commitError) {
									await client
										.deleteAsset(asset.id)
										.catch((cleanupErr) =>
											reportError(
												"nodetool.connect: orphan asset cleanup failed",
												cleanupErr,
												BACKGROUND_CONTEXT,
											),
										);
									throw commitError;
								}
								return {
									kind: "json",
									status: 201,
									value: {
										mediaId: row.mediaId,
										contentType: row.contentType,
										name: row.name,
										size: row.size,
										width: row.width,
										height: row.height,
										duration: row.duration,
									} as JsonValue,
								};
							});
						} catch (error) {
							if (isOfflineError(error)) {
								return { kind: "error", status: 503, message: "NodeTool server is unreachable" };
							}
							reportError("nodetool.connect: upload route error", error, BACKGROUND_CONTEXT);
							return {
								kind: "error",
								status: 502,
								message: error instanceof Error ? error.message : "Upload failed",
							};
						}
					},
				},
			},
		});
	});
}
