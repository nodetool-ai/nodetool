/**
 * JS script reads shared by the read guest and the native daemon's oracle.
 * They answer as the `jsScripts` router of the server: the stored project, and
 * a list of one project or all, newest first.
 */

import { JsScript } from "@nodetool-ai/models/reads";
import {
  jsScriptResponse,
  type JsScriptListItem
} from "@nodetool-ai/protocol/api-schemas/js-scripts.js";
import { hasDocumentRole, loadSharedDocument } from "../access.js";
import { inIdOrder } from "./scope.js";

type JsScriptResponse = ReturnType<typeof jsScriptResponse.parse>;

export function toJsScriptListItem(script: JsScript): JsScriptListItem {
  const document = script.toDocument();
  return {
    id: script.id,
    projectId: script.project_id,
    name: script.name,
    description: document.description,
    inputs: document.inputs,
    outputs: document.outputs,
    updatedAt: script.updated_at
  };
}

/** A JS script the caller may view: the owner's, or one shared with them. */
export async function getJsScript(userId: string, id: string): Promise<JsScriptResponse | null> {
  const script = await loadSharedDocument("jsscript", id, userId);
  if (!script || !(await hasDocumentRole("jsscript", script, userId, "viewer"))) return null;
  return jsScriptResponse.parse(script.toResponse());
}

/** The JS scripts with these full ids that the caller may view. */
export async function getJsScripts(
  userId: string,
  ids: readonly string[]
): Promise<JsScriptResponse[]> {
  const out: JsScriptResponse[] = [];
  for (const script of inIdOrder(ids, await JsScript.getMany<JsScript>(ids))) {
    if (await hasDocumentRole("jsscript", script, userId, "viewer")) {
      out.push(jsScriptResponse.parse(script.toResponse()));
    }
  }
  return out;
}

/** The caller's JS scripts as list items, of one project or all. */
export async function listJsScripts(
  userId: string,
  input: { projectId?: string }
): Promise<JsScriptListItem[]> {
  const scripts = input.projectId
    ? await JsScript.listByProject(input.projectId, userId)
    : await JsScript.listByUser(userId);
  return scripts.map(toJsScriptListItem);
}
