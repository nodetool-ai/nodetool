/**
 * The script side of the script ↔ storyboard link: the `scripts.storyboard_id`
 * back-pointer (design §1.2).
 *
 * The board owns the link — `Screenplay.script_id` is what validation reads —
 * and this column is the navigation pointer back. Both tools that create a
 * linked pair stamp it, and they stamp it last: the pointer is only written
 * once the row it names exists and the board carries the forward link, so a
 * write that fails leaves a consistent unlinked-but-valid script rather than a
 * pointer at something no board confirms (design §7).
 */

import {
  getDefaultModelInterfaces,
  type ProcessingContextModelInterfaces
} from "@nodetool-ai/runtime";

const CAS_ATTEMPTS = 2;

async function resolveScriptStore(
  store?: ProcessingContextModelInterfaces
): Promise<ProcessingContextModelInterfaces> {
  if (store !== undefined) return store;
  const defaults = getDefaultModelInterfaces();
  if (defaults?.getScript && defaults?.updateScript) return defaults;
  const { drizzleFallbackStore } = await import("./drizzle-fallback-store.js");
  return drizzleFallbackStore();
}

/**
 * Point `scriptId` at `storyboardId` (or clear it with `null`), CAS on the
 * script's `updated_at`. Returns the failure as a message rather than throwing:
 * the callers report it beside the resource they did create.
 */
export async function stampScriptStoryboardId(
  scriptId: string,
  storyboardId: string | null,
  userId: string | undefined,
  store?: ProcessingContextModelInterfaces
): Promise<{ ok: true } | { error: string }> {
  const activeStore = await resolveScriptStore(store);
  if (!activeStore.getScript || !activeStore.updateScript) {
    return { error: "Script store methods are not available on this store." };
  }
  const ownerId = userId ?? "1";
  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    const row = await activeStore.getScript({ userId: ownerId, id: scriptId });
    if (!row) {
      return { error: `Script ${scriptId} was not found.` };
    }
    const rec = row as unknown as Record<string, unknown>;
    const currentLink =
      typeof rec["storyboard_id"] === "string" ? rec["storyboard_id"] : null;
    if (currentLink === storyboardId) return { ok: true };
    const baseUpdatedAt =
      typeof rec["updated_at"] === "string" ? rec["updated_at"] : undefined;
    const saved = await activeStore.updateScript({
      userId: ownerId,
      id: scriptId,
      storyboardId,
      ...(baseUpdatedAt !== undefined && { baseUpdatedAt })
    });
    if (saved) return { ok: true };
  }
  return {
    error: `Script ${scriptId} is being modified concurrently, so its storyboard back-pointer could not be written.`
  };
}
