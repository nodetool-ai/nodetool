/**
 * The shared reads under a {@link ProjectScope} (daemon.md 5.4). Each kind has
 * the get, getMany and list of the read guest. A get of a row outside the
 * scope throws {@link ScopeDenied}. A getMany answers only the rows inside
 * it. A list puts the project in its query, before the page limit, so a page
 * never fills with rows of another project. A message has no project column:
 * its project is the project of its thread. Without a scope, or with every
 * project in scope, each function is the plain read.
 */

import { Thread } from "@nodetool-ai/models/reads";
import { getApplication, getApplications, listApplications } from "./applications.js";
import { getAsset, getAssets, listAssets } from "./assets.js";
import { getEntities, getEntity, listEntities } from "./entities.js";
import { getImageDocument, getImageDocuments, listImageDocuments } from "./image-documents.js";
import { getJob, getJobs, listJobs } from "./jobs.js";
import { getJsScript, getJsScripts, listJsScripts } from "./js-scripts.js";
import { getMessage, getMessages, listMessages } from "./messages.js";
import { getProject, getProjects, listProjects } from "./projects.js";
import {
  ScopeDenied,
  isLimited,
  requireInScope,
  scopeCovers,
  type ProjectScope
} from "./scope.js";
import { getScript, getScripts, listScripts } from "./scripts.js";
import { getStoryboard, getStoryboards, listStoryboards } from "./storyboards.js";
import { getThread, getThreads, listThreads } from "./threads.js";
import { getTimeline, getTimelines, listTimelines } from "./timelines.js";
import { getWorkflow, getWorkflows, listWorkflows } from "./workflows.js";

/** A row or a response that names its project in one of the two spellings. */
interface Located {
  user_id?: string;
  project_id?: string | null;
  projectId?: string | null;
}

type Scope = ProjectScope | undefined;

/** Whether `scope` covers `row`. A row that names no project is outside a limited scope. */
function covers(scope: Scope, userId: string, row: Located): boolean {
  if (!isLimited(scope)) return true;
  const projectId = row.project_id !== undefined ? row.project_id : row.projectId;
  if (projectId === undefined) return false;
  return scopeCovers(scope, row.user_id ?? userId, projectId);
}

function guard<T extends Located>(scope: Scope, userId: string, row: T | null, what: string): T | null {
  if (row && !covers(scope, userId, row)) {
    throw new ScopeDenied(`${what} is in a project outside the granted scope`);
  }
  return row;
}

function keep<T extends Located>(scope: Scope, userId: string, rows: readonly T[]): T[] {
  return rows.filter((row) => covers(scope, userId, row));
}

/**
 * The project a list queries. Under a limited scope a list reads one project:
 * the one it names, which the scope must cover, or the single project of the
 * scope.
 */
function listProject(scope: Scope, requested: string | undefined, what: string): string | undefined {
  if (!isLimited(scope)) return requested;
  if (requested !== undefined) {
    if (!scope.projects.includes(requested)) {
      throw new ScopeDenied(`${what} of project ${requested} is outside the granted scope`);
    }
    return requested;
  }
  const [only, ...rest] = scope.projects;
  if (only === undefined || rest.length > 0) {
    throw new ScopeDenied(`${what} under a scope of ${scope.projects.length} projects must name one project`);
  }
  return only;
}

/** `query` with the project of {@link listProject} under `key`. */
function inProject<Q extends object, K extends "project_id" | "projectId">(
  scope: Scope,
  query: Q & Partial<Record<K, string>>,
  key: K,
  what: string
): Q {
  const project = listProject(scope, query[key], what);
  return project === undefined ? query : { ...query, [key]: project };
}

/** The owner and project of a thread, for the messages of that thread. */
async function requireThreadInScope(scope: Scope, threadId: string): Promise<void> {
  if (!isLimited(scope)) return;
  const thread = await Thread.get<Thread>(threadId);
  if (!thread) throw new ScopeDenied("the message's thread is outside the granted scope");
  requireInScope(scope, thread.user_id, thread.project_id, "the message's thread");
}

export const scopedReads = {
  assets: {
    get: async (userId: string, id: string, scope?: ProjectScope) =>
      guard(scope, userId, await getAsset(userId, id), "asset"),
    getMany: async (userId: string, ids: readonly string[], scope?: ProjectScope) =>
      keep(scope, userId, await getAssets(userId, ids)),
    list: async (userId: string, query: Parameters<typeof listAssets>[1], scope?: ProjectScope) => {
      const page = await listAssets(userId, inProject(scope, query, "project_id", "assets"));
      return { ...page, assets: keep(scope, userId, page.assets) };
    }
  },
  workflows: {
    get: async (userId: string, id: string, scope?: ProjectScope) => {
      const found = await getWorkflow(userId, id);
      if (found) guard(scope, userId, found.workflow, "workflow");
      return found;
    },
    getMany: async (userId: string, ids: readonly string[], scope?: ProjectScope) =>
      keep(scope, userId, await getWorkflows(userId, ids)),
    list: async (userId: string, query: Parameters<typeof listWorkflows>[1], scope?: ProjectScope) => {
      const page = await listWorkflows(userId, inProject(scope, query, "project_id", "workflows"));
      return { ...page, workflows: keep(scope, userId, page.workflows) };
    }
  },
  jobs: {
    get: async (userId: string, id: string, scope?: ProjectScope) =>
      guard(scope, userId, await getJob(userId, id), "job"),
    getMany: async (userId: string, ids: readonly string[], scope?: ProjectScope) =>
      keep(scope, userId, await getJobs(userId, ids)),
    list: async (userId: string, query: Parameters<typeof listJobs>[1], scope?: ProjectScope) => {
      const page = await listJobs(userId, inProject(scope, query, "project_id", "jobs"));
      return { ...page, jobs: keep(scope, userId, page.jobs) };
    }
  },
  threads: {
    get: async (userId: string, id: string, scope?: ProjectScope) =>
      guard(scope, userId, await getThread(userId, id), "thread"),
    getMany: async (userId: string, ids: readonly string[], scope?: ProjectScope) =>
      keep(scope, userId, await getThreads(userId, ids)),
    list: async (userId: string, query: Parameters<typeof listThreads>[1], scope?: ProjectScope) => {
      const page = await listThreads(userId, inProject(scope, query, "project_id", "threads"));
      return { ...page, threads: keep(scope, userId, page.threads) };
    }
  },
  messages: {
    get: async (userId: string, id: string, scope?: ProjectScope) => {
      const message = await getMessage(userId, id);
      if (message) await requireThreadInScope(scope, message.thread_id);
      return message;
    },
    getMany: async (userId: string, ids: readonly string[], scope?: ProjectScope) => {
      const messages = await getMessages(userId, ids);
      if (!isLimited(scope)) return messages;
      const threads = await Thread.getMany<Thread>([...new Set(messages.map((message) => message.thread_id))]);
      const inScope = new Set(
        threads
          .filter((thread) => scopeCovers(scope, thread.user_id, thread.project_id))
          .map((thread) => thread.id)
      );
      return messages.filter((message) => inScope.has(message.thread_id));
    },
    list: async (userId: string, query: Parameters<typeof listMessages>[1], scope?: ProjectScope) => {
      await requireThreadInScope(scope, query.thread_id);
      return listMessages(userId, query);
    }
  },
  projects: {
    get: async (userId: string, id: string, scope?: ProjectScope) => {
      const project = await getProject(userId, id);
      if (project && isLimited(scope) && !scope.projects.includes(project.id)) {
        throw new ScopeDenied("project is outside the granted scope");
      }
      return project;
    },
    getMany: async (userId: string, ids: readonly string[], scope?: ProjectScope) => {
      const projects = await getProjects(userId, ids);
      return isLimited(scope) ? projects.filter((project) => scope.projects.includes(project.id)) : projects;
    },
    list: async (userId: string, query: Parameters<typeof listProjects>[1], scope?: ProjectScope) => {
      if (!isLimited(scope)) return listProjects(userId, query);
      // The scope is the page: its projects are read by id, so no limit drops one.
      const archived = query?.archived === true;
      return (await getProjects(userId, scope.projects)).filter(
        (project) => (project.archived_at != null) === archived
      );
    }
  },
  scripts: {
    get: async (userId: string, id: string, scope?: ProjectScope) =>
      guard(scope, userId, await getScript(userId, id), "script"),
    getMany: async (userId: string, ids: readonly string[], scope?: ProjectScope) =>
      keep(scope, userId, await getScripts(userId, ids)),
    list: async (userId: string, query: Parameters<typeof listScripts>[1], scope?: ProjectScope) =>
      keep(scope, userId, await listScripts(userId, inProject(scope, query, "projectId", "scripts")))
  },
  storyboards: {
    get: async (userId: string, id: string, scope?: ProjectScope) =>
      guard(scope, userId, await getStoryboard(userId, id), "storyboard"),
    getMany: async (userId: string, ids: readonly string[], scope?: ProjectScope) =>
      keep(scope, userId, await getStoryboards(userId, ids)),
    list: async (userId: string, query: Parameters<typeof listStoryboards>[1], scope?: ProjectScope) =>
      keep(scope, userId, await listStoryboards(userId, inProject(scope, query, "projectId", "storyboards")))
  },
  imageDocuments: {
    get: async (userId: string, id: string, scope?: ProjectScope) =>
      guard(scope, userId, await getImageDocument(userId, id), "image document"),
    getMany: async (userId: string, ids: readonly string[], scope?: ProjectScope) =>
      keep(scope, userId, await getImageDocuments(userId, ids)),
    list: async (userId: string, query: Parameters<typeof listImageDocuments>[1], scope?: ProjectScope) =>
      keep(scope, userId, await listImageDocuments(userId, inProject(scope, query, "projectId", "image documents")))
  },
  timelines: {
    get: async (userId: string, id: string, scope?: ProjectScope) =>
      guard(scope, userId, await getTimeline(userId, id), "timeline"),
    getMany: async (userId: string, ids: readonly string[], scope?: ProjectScope) =>
      keep(scope, userId, await getTimelines(userId, ids)),
    list: async (userId: string, query: Parameters<typeof listTimelines>[1], scope?: ProjectScope) =>
      keep(scope, userId, await listTimelines(userId, inProject(scope, query, "projectId", "timelines")))
  },
  jsScripts: {
    get: async (userId: string, id: string, scope?: ProjectScope) =>
      guard(scope, userId, await getJsScript(userId, id), "JS script"),
    getMany: async (userId: string, ids: readonly string[], scope?: ProjectScope) =>
      keep(scope, userId, await getJsScripts(userId, ids)),
    list: async (userId: string, query: Parameters<typeof listJsScripts>[1], scope?: ProjectScope) =>
      keep(scope, userId, await listJsScripts(userId, inProject(scope, query, "projectId", "JS scripts")))
  },
  applications: {
    get: async (userId: string, id: string, scope?: ProjectScope) =>
      guard(scope, userId, await getApplication(userId, id), "application"),
    getMany: async (userId: string, ids: readonly string[], scope?: ProjectScope) =>
      keep(scope, userId, await getApplications(userId, ids)),
    list: async (userId: string, query: Parameters<typeof listApplications>[1], scope?: ProjectScope) =>
      keep(scope, userId, await listApplications(userId, inProject(scope, query, "projectId", "applications")))
  },
  entities: {
    get: async (userId: string, id: string, scope?: ProjectScope) =>
      guard(scope, userId, await getEntity(userId, id), "entity"),
    getMany: async (userId: string, ids: readonly string[], scope?: ProjectScope) =>
      keep(scope, userId, await getEntities(userId, ids)),
    list: async (userId: string, query: Parameters<typeof listEntities>[1], scope?: ProjectScope) =>
      keep(scope, userId, await listEntities(userId, inProject(scope, query, "projectId", "entities")))
  }
};

/** The row kinds of {@link scopedReads}, by the prefix of their read procedures. */
export type ScopedReadKind = keyof typeof scopedReads;
