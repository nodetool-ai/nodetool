// The model service of a run whose database a NodeTool daemon owns
// (docs/plans/native-apps/daemon.md, section 10, and sidecar.md 3.3). No
// repository and no SQLite handle exist here. The mapping of each method onto
// daemon calls is the store of @nodetool-ai/daemon-store, which a Node host
// runs too. This file supplies its transport: the host function `models.call`,
// on the embedder's connection and under its grants. A method whose daemon
// capability a build lacks rejects with the daemon's `unsupported` error.
import { isRecord } from '@nodetool-ai/protocol';
import { DAEMON_STORE_CALLS, FILE_METHODS, createDaemonStore } from '@nodetool-ai/daemon-store';

/**
 * The daemon method each model method calls. The methods that write host
 * files are absent: the guest writes no file outside its grants. createAsset
 * and updateAssetBytes have no daemon call (DAEMON_MODEL_GAPS).
 */
export const DAEMON_MODEL_CALLS = Object.freeze(Object.fromEntries(
  Object.entries(DAEMON_STORE_CALLS).filter(([name]) => !FILE_METHODS.includes(name))));

export const DAEMON_MODEL_GAPS = Object.freeze(['createAsset', 'updateAssetBytes']);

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
export function createDaemonModels({ userId, call = hostModelCall(), localPath = hostAssetLocalPath(), mutationId = hostMutationId }) {
  if (!userId) throw new Error('A resource owner is required');
  const interfaces = createDaemonStore(call, userId, { newId: mutationId });
  const models = { interfaces, repository: null, daemon: true, close() {} };
  if (localPath) models.localPath = (uri) => localPath(uri);
  return models;
}
