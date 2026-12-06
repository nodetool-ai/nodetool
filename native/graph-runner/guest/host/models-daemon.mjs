// The model service of a run whose database a NodeTool daemon owns
// (docs/plans/native-apps/daemon.md, section 10). No repository and no SQLite
// handle exist here: every method of MODEL_METHODS is one or two daemon calls
// through the host function `models.call`, on the embedder's connection and
// under its grants. Reads are rows.* and documents.load. A document write is
// documents.save with a fresh mutationId and the caller's base revision, so a
// run gets the save rules of the server. Row writes are the methods of
// rows.write.v1. A method whose daemon capability a build lacks rejects with
// the daemon's `unsupported` error.
import { isRecord } from '@nodetool-ai/protocol';
import { entityFromRow } from './models-documents.mjs';

/**
 * The daemon method each model method calls. createAsset and updateAssetBytes
 * have none: the service omits them (DAEMON_MODEL_GAPS).
 */
export const DAEMON_MODEL_CALLS = Object.freeze({
  getSetting: 'settings.list', listSettings: 'settings.list',
  getJob: 'rows.get', getHostJob: 'rows.get', listJobs: 'rows.list',
  getAssetInfo: 'rows.get', getAsset: 'rows.get', listAssets: 'rows.list', listFolderAssets: 'rows.list',
  getMessages: 'rows.list', getMessage: 'rows.get', listMessages: 'rows.list',
  createMessage: 'messages.create', createHostMessage: 'messages.create',
  getThread: 'rows.get', listThreads: 'rows.list',
  createThread: 'threads.create', updateThread: 'threads.update', deleteThread: 'threads.remove',
  getWorkflow: 'rows.get', listWorkflows: 'rows.list',
  createWorkflow: 'workflows.create', updateWorkflow: 'documents.save', deleteWorkflow: 'workflows.remove',
  getProject: 'rows.get', listProjects: 'rows.list',
  createProject: 'projects.create', updateProject: 'projects.update', deleteProject: 'projects.remove',
  getImageDocument: 'documents.load', listImageDocuments: 'rows.list',
  createImageDocument: 'documents.create', updateImageDocument: 'documents.save', deleteImageDocument: 'documents.remove',
  getTimelineSequence: 'documents.load', listTimelineSequences: 'rows.list',
  createTimelineSequence: 'documents.create', updateTimelineSequence: 'documents.save', deleteTimelineSequence: 'documents.remove',
  getScript: 'documents.load', listScripts: 'rows.list',
  createScript: 'documents.create', updateScript: 'documents.save', deleteScript: 'documents.remove',
  getStoryboard: 'documents.load', listStoryboards: 'rows.list', findRecastStoryboard: 'rows.list',
  createStoryboard: 'documents.create', updateStoryboard: 'documents.save', deleteStoryboard: 'documents.remove',
  listEntities: 'rows.list', getEntity: 'rows.get',
  upsertEntity: 'entities.upsert', updateEntity: 'entities.update', deleteEntity: 'entities.remove'
});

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

const info = (asset) => asset && ({ id: asset.id, name: asset.name, content_type: asset.content_type, metadata: asset.metadata ?? null });
const norm = (value) => String(value ?? '').trim().toLowerCase();

/** The rows and the next cursor of a rows.list answer, whatever the kind names its array. */
function pageOf(reply) {
  const body = reply.payload;
  if (Array.isArray(body)) return { rows: body, next: null };
  const rows = isRecord(body) ? Object.values(body).find((value) => Array.isArray(value)) ?? [] : [];
  const next = reply.result?.nextCursor || body?.next || body?.next_cursor || null;
  return { rows, next: next || null };
}

/** The kinds whose list query names the project as `projectId`. */
const CAMEL_PROJECT_KINDS = new Set(['image_document', 'timeline', 'script', 'storyboard']);

const DOCUMENT_KINDS = { ImageDocument: 'image_document', TimelineSequence: 'timeline', Script: 'script', Storyboard: 'storyboard' };

/**
 * The model service over `call(method, params, body)`. The shape is that of
 * createGuestModels: `interfaces` holds every method of MODEL_METHODS, and
 * `repository` is null because the daemon owns the database.
 */
export function createDaemonModels({ userId, call = hostModelCall(), localPath = hostAssetLocalPath(), mutationId = hostMutationId }) {
  if (!userId) throw new Error('A resource owner is required');
  const missing = (error) => error?.code === 'not_found';
  const orNull = (promise) => promise.catch((error) => { if (missing(error)) return null; throw error; });
  const row = async (kind, id) => (id ? (await call('rows.get', { kind, id })).payload ?? null : null);
  const list = async (kind, query, cursor) => pageOf(await call('rows.list', { kind, query: { ...query, ...(cursor ? { cursor } : {}) } }));
  // The list of a document kind takes the project as `projectId`, and the list of a row kind as `project_id`.
  const scoped = (kind, projectId, query = {}) => (projectId && projectId !== 'default'
    ? { ...query, [CAMEL_PROJECT_KINDS.has(kind) ? 'projectId' : 'project_id']: projectId } : { ...query });
  // rows.get of a workflow answers the row with the caller's role.
  const workflowRow = async (id) => {
    const found = await row('workflow', id);
    return isRecord(found?.workflow) ? found.workflow : found;
  };
  const load = (kind, id) => orNull(call('documents.load', { kind, id }).then((reply) => reply.payload));
  // A save answers the revision. The stored document is read again, as the
  // local repository answers the row it wrote.
  const save = async (kind, id, baseUpdatedAt, body) => {
    const base = baseUpdatedAt ?? (await call('documents.load', { kind, id })).result?.revision?.updatedAt;
    await call('documents.save', { kind, id, mutationId: mutationId(), base: { updatedAt: base } }, body);
    return load(kind, id);
  };
  const removed = (promise) => promise.then(() => true, (error) => { if (missing(error)) return false; throw error; });
  const assetId = (uri) => String(uri ?? '').replace(/^asset:\/\//, '').split(/[?#]/)[0].split('/').pop().replace(/\.[A-Za-z0-9]+$/, '');

  const interfaces = {
    async getSetting({ key }) {
      const found = (await interfaces.listSettings({ userId, keys: [key] }))[0];
      return found?.value || null;
    },
    async listSettings({ keys } = {}) {
      const wanted = keys ? new Set(keys) : null;
      const settings = (await call('settings.list', {})).payload?.settings ?? [];
      return settings.filter((entry) => !wanted || wanted.has(entry.env_var))
        .map((entry) => ({ key: entry.env_var, value: entry.is_secret ? null : entry.value ?? null,
          description: entry.description ?? '', updated_at: entry.updated_at ?? null }));
    },
    async getJob({ jobId }) { return row('job', jobId); },
    async getHostJob({ id }) { return row('job', id); },
    async listJobs({ projectId, query = {}, cursor } = {}) { return list('job', scoped('job', projectId, query), cursor); },

    async getAssetInfo({ assetId: key }) { return info(await row('asset', assetId(key))) ?? null; },
    async getAsset({ id }) { return row('asset', assetId(id)); },
    async listAssets({ projectId, query = {}, cursor } = {}) { return list('asset', scoped('asset', projectId, query), cursor); },
    async listFolderAssets({ folderId }) {
      const folder = await row('asset', assetId(folderId));
      if (!folder || folder.content_type !== 'folder') return null;
      const queue = [folder.id], seen = new Set(), out = [];
      for (let i = 0; i < queue.length; i++) {
        if (seen.has(queue[i])) continue;
        seen.add(queue[i]);
        let cursor = null;
        do {
          const page = await list('asset', { parent_id: queue[i] }, cursor);
          for (const asset of page.rows) {
            if (asset.content_type === 'folder') queue.push(asset.id);
            else out.push({ id: asset.id, name: asset.name, content_type: asset.content_type });
          }
          cursor = page.next;
        } while (cursor);
      }
      return out.sort((a, b) => a.name.localeCompare(b.name));
    },
    // createAsset and updateAssetBytes are absent, as they are in a local run
    // with no asset store: the bytes need assets.stage and assets.import, and
    // models.call carries JSON only.

    async createMessage({ req }) {
      return (await call('messages.create', {}, { ...req, ...(req.thread_id ? { ensure_thread: true } : {}) })).payload;
    },
    async createHostMessage({ input }) { return (await call('messages.create', {}, input)).payload; },
    async getMessages({ threadId, limit, startKey, reverse = false }) {
      const page = await list('message', { thread_id: threadId, limit, reverse }, startKey);
      return { messages: page.rows, next: page.next };
    },
    async getMessage({ id }) { return row('message', id); },
    async listMessages({ query, cursor }) { return list('message', query, cursor); },

    async getThread({ id }) { return row('thread', id); },
    async listThreads({ projectId, query = {}, cursor } = {}) { return list('thread', scoped('thread', projectId, query), cursor); },
    async createThread({ projectId, input }) {
      if (input.id) {
        const existing = await row('thread', input.id);
        if (existing) return existing;
      }
      return (await call('threads.create', {}, { project_id: projectId ?? 'default', workflow_id: input.workflow_id ?? null,
        title: input.title ?? 'New Thread', kind: input.kind ?? 'chat' })).payload;
    },
    async updateThread({ id, patch }) {
      if (patch.title === undefined) return row('thread', id);
      return orNull(call('threads.update', {}, { id, title: patch.title }).then((reply) => reply.payload));
    },
    async deleteThread({ id }) { return removed(call('threads.remove', {}, { id })); },

    async getWorkflow({ id }) { return workflowRow(id); },
    async listWorkflows({ projectId, query = {}, cursor } = {}) { return list('workflow', scoped('workflow', projectId, query), cursor); },
    async createWorkflow({ projectId, input }) {
      return (await call('workflows.create', {}, { ...input, project_id: projectId ?? input.project_id ?? 'default' })).payload;
    },
    async updateWorkflow({ id, patch }) {
      const current = await workflowRow(id);
      if (!current) return null;
      await call('documents.save', { kind: 'workflow', id, mutationId: mutationId(), base: { updatedAt: current.updated_at } },
        { name: current.name, graph: current.graph, ...patch });
      return workflowRow(id);
    },
    async deleteWorkflow({ id }) { return removed(call('workflows.remove', {}, { id })); },

    async getProject({ id }) { return row('project', id); },
    async listProjects({ query = {} } = {}) { return list('project', query); },
    // The projects.* methods take their input as params and no payload.
    async createProject({ input }) { return (await call('projects.create', { ...input })).payload; },
    async updateProject({ id, patch }) { return orNull(call('projects.update', { id, patch }).then((reply) => reply.payload)); },
    async deleteProject({ id }) { return removed(call('projects.remove', { id })); },

    async findRecastStoryboard({ projectId, templateId, recastKey }) {
      const page = await list('storyboard', scoped('storyboard', projectId, { limit: 1000 }));
      return page.rows.find((board) => board.document?.templateId === templateId
        && board.document?.recastKey === recastKey) ?? null;
    },

    async getEntity({ id }) { return entityFromRow(await row('asset', id)); },
    async listEntities({ projectId, kind, tags, nameContains, limit }) {
      const wanted = nameContains ? norm(nameContains) : '';
      const page = await list('asset', scoped('asset', projectId, { content_type: 'image', page_size: 1000 }));
      const matched = page.rows.map(entityFromRow).filter((entity) => entity !== null)
        .filter((entity) => (!kind || entity.kind === kind) && (!wanted || norm(entity.name).includes(wanted))
          && (!tags?.length || tags.every((tag) => (entity.tags ?? []).includes(tag))));
      return limit !== undefined ? matched.slice(0, Math.max(limit, 0)) : matched;
    },
    async upsertEntity({ userId: _owner, ...args }) { return (await call('entities.upsert', {}, args)).payload; },
    async updateEntity({ userId: _owner, ...args }) {
      return orNull(call('entities.update', {}, args).then((reply) => reply.payload));
    },
    async deleteEntity({ id }) { return removed(call('entities.remove', {}, { id })); }
  };

  // The four document kinds share one set of methods.
  for (const [suffix, kind] of Object.entries(DOCUMENT_KINDS)) {
    const plural = suffix === 'TimelineSequence' ? 'TimelineSequences' : `${suffix}s`;
    interfaces[`get${suffix}`] = async ({ id }) => load(kind, id);
    interfaces[`list${plural}`] = async ({ projectId, timelineId, limit }) =>
      (await list(kind, scoped(kind, projectId, { limit: limit ?? 50, ...(timelineId ? { timeline_id: timelineId } : {}) }))).rows;
    interfaces[`create${suffix}`] = async ({ userId: _owner, sequence, ...args }) =>
      (await call('documents.create', { kind, projectId: (sequence ?? args).projectId }, sequence ?? args)).payload;
    interfaces[`delete${suffix}`] = async ({ id }) => removed(call('documents.remove', { kind, id }));
  }
  interfaces.updateTimelineSequence = async ({ id, sequence, baseUpdatedAt }) => save('timeline', id, baseUpdatedAt, sequence);
  for (const [suffix, kind] of [['ImageDocument', 'image_document'], ['Script', 'script'], ['Storyboard', 'storyboard']]) {
    interfaces[`update${suffix}`] = async ({ userId: _owner, id, baseUpdatedAt, expectedUpdatedAt, ...body }) =>
      save(kind, id, baseUpdatedAt ?? expectedUpdatedAt, body);
  }

  for (const name of Object.keys(interfaces)) {
    const operation = interfaces[name];
    interfaces[name] = (args) => {
      if (args?.userId !== userId) throw new Error('Model operation is not authorized for this user');
      return operation(args);
    };
  }

  const models = { interfaces, repository: null, daemon: true, close() {} };
  if (localPath) models.localPath = (uri) => localPath(uri);
  return models;
}
