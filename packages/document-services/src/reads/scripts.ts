/** Script reads shared by the tRPC router and the read guest. */

import { Script, countScriptLines } from "@nodetool-ai/models/reads";
import {
  scriptResponse,
  type ScriptListItem
} from "@nodetool-ai/protocol/api-schemas/scripts.js";
import { hasDocumentRole, loadSharedDocument } from "../access.js";
import { inIdOrder, underPersonal } from "./scope.js";

type ScriptResponse = ReturnType<typeof scriptResponse.parse>;

export function toScriptListItem(script: Script): ScriptListItem {
  return {
    id: script.id,
    projectId: script.project_id,
    name: script.name,
    lineCount: countScriptLines(script.toDocument()),
    updatedAt: script.updated_at
  };
}

/** A script the caller may view: the owner's, or one shared with them. */
export async function getScript(userId: string, id: string): Promise<ScriptResponse | null> {
  const script = await loadSharedDocument("script", id, userId);
  if (!script || !(await hasDocumentRole("script", script, userId, "viewer"))) {
    return null;
  }
  return scriptResponse.parse(underPersonal(script).toResponse());
}

/** The scripts with these full ids that the caller may view. */
export async function getScripts(
  userId: string,
  ids: readonly string[]
): Promise<ScriptResponse[]> {
  const out: ScriptResponse[] = [];
  for (const script of inIdOrder(ids, await Script.getMany<Script>(ids))) {
    if (await hasDocumentRole("script", script, userId, "viewer")) {
      out.push(scriptResponse.parse(underPersonal(script).toResponse()));
    }
  }
  return out;
}

/** The caller's scripts, of one project or all, optionally of one timeline. */
export async function listScripts(
  userId: string,
  input: { projectId?: string; timelineId?: string }
): Promise<ScriptListItem[]> {
  const items = input.projectId
    ? await Script.listByProject(input.projectId, userId)
    : await Script.listByUser(userId);
  return items
    .filter(
      (script) => input.timelineId === undefined || script.timeline_id === input.timelineId
    )
    .map((script) => toScriptListItem(underPersonal(script)));
}
