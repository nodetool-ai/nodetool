// The model service of a run whose database a NodeTool daemon owns
// (docs/plans/native-apps/daemon.md, section 10, and sidecar.md 3.3). No
// repository and no SQLite handle exist here. The mapping of each method onto
// daemon calls is the store of @nodetool-ai/daemon-store, which a Node host
// runs too. This file supplies its transport: the host function `models.call`,
// on the embedder's connection and under its grants. A method whose daemon
// capability a build lacks rejects with the daemon's `unsupported` error.
import { writeFile as defaultWriteFile, unlink as defaultUnlink } from 'node:fs/promises';
import { tmpdir as defaultTmpdir } from 'node:os';
import { isRecord } from '@nodetool-ai/protocol';
import { DAEMON_STORE_CALLS, FILE_METHODS, createDaemonStore } from '@nodetool-ai/daemon-store';

/**
 * The daemon method each model method calls. The file-handle methods of
 * daemon-store stay out, while `createAsset` and `updateAssetBytes` stage
 * bytes and publish through `assets.import` / `assets.replaceBytes`.
 */
export const DAEMON_MODEL_CALLS = Object.freeze({
  ...Object.fromEntries(Object.entries(DAEMON_STORE_CALLS).filter(([name]) => !FILE_METHODS.includes(name))),
  createAsset: 'assets.import',
  updateAssetBytes: 'assets.replaceBytes'
});

export const DAEMON_MODEL_GAPS = Object.freeze([]);

const NOT_OWNER_MESSAGE = 'Model operation is not authorized for this user';

/** Strips keys with undefined values before sending daemon params. */
function defined(fields) {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}

/** The id of an `asset://` URI or a bare id, without an extension. */
function assetIdOf(uri) {
  const raw = String(uri ?? '').replace(/^asset:\/\//, '').split(/[?#]/)[0] ?? '';
  return (raw.split('/').pop() ?? '').replace(/\.[A-Za-z0-9]+$/, '');
}

/** A mutationId of documents.save: 32 lowercase hex characters. */
const hostMutationId = () => globalThis.__host.context.randomUUID().replaceAll('-', '');

/** An Error with the daemon's wire code in `code` (daemon.md 4.5). */
function daemonError(error) {
  let detail;
  // A message that is no JSON is an error of the transport: it stays what it is.
  try { detail = JSON.parse(String(error?.message ?? '')); } catch { return error; }
  if (!isRecord(detail) || typeof detail.code !== 'string') return error;
  const out = new Error(String(detail.message || detail.code));
  out.code = detail.code;
  if (detail.subject) out.subject = detail.subject;
  return out;
}

/**
 * The transport of createDaemonModels over the host function. Resolves to
 * `{ result, payload }` of the daemon's response.
 */
export function hostModelCall() {
  const host = globalThis.__host?.context;
  if (!host?.has?.('models.call')) throw new Error("The host function 'models.call' is not granted");
  return async (method, params = {}, body) => {
    const request = JSON.stringify({ method, params, payload: body === undefined ? '' : JSON.stringify(body) });
    try {
      return JSON.parse(await host.callAsync('models.call', request));
    } catch (error) {
      throw daemonError(error);
    }
  };
}

/** The local file of an asset from the host, or null. Null when the host grants no lookup. */
export function hostAssetLocalPath() {
  const host = globalThis.__host?.context;
  if (!host?.has?.('assets.localPath')) return null;
  return async (uri) => {
    const path = JSON.parse(await host.callAsync('assets.localPath', JSON.stringify({ uri: String(uri) })));
    return typeof path === 'string' && path ? path : null;
  };
}

/**
 * The model service over `call(method, params, body)`. The shape is that of
 * createGuestModels: `interfaces` holds the methods of DAEMON_MODEL_CALLS,
 * and `repository` is null because the daemon owns the database.
 */
export function createDaemonModels({ userId, call = hostModelCall(), localPath = hostAssetLocalPath(), mutationId = hostMutationId, files } = {}) {
  if (!userId) throw new Error('A resource owner is required');
  const writeFile = files?.writeFile ?? defaultWriteFile;
  const unlink = files?.unlink ?? defaultUnlink;
  const tempDir = files?.tempDir ?? defaultTmpdir;

  const assertOwner = (args) => {
    if (args?.userId !== userId) throw new Error(NOT_OWNER_MESSAGE);
  };

  const stageAsset = async (params) => {
    const reply = await call('assets.stage', defined(params));
    const result = isRecord(reply?.result) ? reply.result : {};
    const handle = typeof result.handle === 'string' ? result.handle : '';
    const stagedPath = typeof result.path === 'string' ? result.path : '';
    if (!handle || !stagedPath) throw new Error('assets.stage answered no handle and staging file');
    return { handle, path: stagedPath };
  };

  const writeStagedBytes = async (stagedPath, content, handle) => {
    try {
      await writeFile(stagedPath, content);
      return { source: undefined, cleanup: null };
    } catch (error) {
      if (error?.code !== 'EACCES') throw error;
      const dir = typeof tempDir === 'function' ? tempDir() : tempDir;
      if (typeof dir !== 'string' || !dir || dir === '/') throw error;
      const source = `${dir.replace(/\/+$/, '')}/nodetool-stage-${handle}.bin`;
      await writeFile(source, content);
      return {
        source,
        cleanup: async () => {
          try { await unlink(source); } catch {}
        }
      };
    }
  };

  const discardQuietly = async (handle) => {
    try { await call('assets.discard', { handle }); } catch {}
  };

  const baseInterfaces = createDaemonStore(call, userId, { newId: mutationId });
  const interfaces = {
    ...baseInterfaces,
    createAsset(args) {
      assertOwner(args);
      return (async () => {
        if (!(args.content instanceof Uint8Array)) throw new TypeError('Asset content must be Uint8Array');
        const staged = await stageAsset({
          name: args.name,
          contentType: args.contentType ?? undefined,
          projectId: args.projectId ?? undefined
        });
        let cleanup = null;
        try {
          const written = await writeStagedBytes(staged.path, args.content, staged.handle);
          cleanup = written.cleanup;
          const reply = await call('assets.import', defined({
            handle: staged.handle,
            source: written.source,
            parentId: args.parentId ?? undefined,
            metadata: isRecord(args.metadata) && Object.keys(args.metadata).length > 0 ? args.metadata : undefined,
            workflowId: args.workflowId ?? undefined,
            jobId: args.jobId ?? undefined
          }));
          if (!isRecord(reply?.payload)) throw new Error('assets.import answered no asset row');
          return reply.payload;
        } catch (error) {
          await discardQuietly(staged.handle);
          throw error;
        } finally {
          if (cleanup) await cleanup();
        }
      })();
    },
    updateAssetBytes(args) {
      assertOwner(args);
      return (async () => {
        if (!(args.content instanceof Uint8Array)) throw new TypeError('Asset content must be Uint8Array');
        const id = assetIdOf(args.assetId);
        if (!id) return null;
        const existingReply = await call('rows.get', { kind: 'asset', id });
        if (!isRecord(existingReply?.payload)) return null;
        const existing = existingReply.payload;
        const staged = await stageAsset({
          name: args.name ?? (typeof existing.name === 'string' && existing.name ? existing.name : id),
          contentType: args.contentType ?? (typeof existing.content_type === 'string' ? existing.content_type : undefined),
          projectId: typeof existing.project_id === 'string' && existing.project_id ? existing.project_id : undefined
        });
        let cleanup = null;
        try {
          const written = await writeStagedBytes(staged.path, args.content, staged.handle);
          cleanup = written.cleanup;
          const reply = await call('assets.replaceBytes', defined({
            id: typeof existing.id === 'string' && existing.id ? existing.id : id,
            handle: staged.handle,
            source: written.source
          }));
          if (!isRecord(reply?.payload)) throw new Error('assets.replaceBytes answered no asset row');
          const row = reply.payload;
          return {
            id: typeof row.id === 'string' ? row.id : '',
            name: typeof row.name === 'string' ? row.name : '',
            content_type: typeof row.content_type === 'string' ? row.content_type : '',
            metadata: isRecord(row.metadata) ? row.metadata : null
          };
        } catch (error) {
          await discardQuietly(staged.handle);
          throw error;
        } finally {
          if (cleanup) await cleanup();
        }
      })();
    }
  };
  const models = { interfaces, repository: null, daemon: true, close() {} };
  if (localPath) models.localPath = (uri) => localPath(uri);
  return models;
}
