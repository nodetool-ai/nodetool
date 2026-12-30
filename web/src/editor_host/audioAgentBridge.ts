/**
 * audioAgentBridge
 *
 * Bridge between the `ui_audio_*` frontend tools and the audio sample editors
 * open in the workspace. Each one registers an {@link AudioAgentHandler} under
 * its asset id and clears it on unmount, so the tools address an audio asset
 * by id whether or not its tab has focus.
 *
 * Every edit is one undo step in the editor's history and stays unsaved until
 * the user saves or the agent calls `ui_audio_save`.
 */

import type { AudioAgentHandler } from "@nodetool-ai/audio-editor";
import { createAgentHandlerRegistry } from "../lib/tools/agentHandlerRegistry";
export { AUDIO_EDIT_OPS } from "@nodetool-ai/protocol/api-schemas/asset-editor-tool-contracts.js";
export type {
  AudioAgentHandler,
  AudioEditOp,
  AudioRange,
  AudioSnapshot
} from "@nodetool-ai/audio-editor";

const handlers = createAgentHandlerRegistry<AudioAgentHandler>();

export function setAudioAgentHandler(
  assetId: string,
  next: AudioAgentHandler | null
): void {
  handlers.set(assetId, next);
}

export function hasAudioAgentHandler(assetId: string): boolean {
  return handlers.has(assetId);
}

export function listOpenAudioIds(): string[] {
  return [...handlers.keys()];
}

export function getAudioAgentHandler(assetId: string): AudioAgentHandler {
  const handler = handlers.get(assetId);
  if (!handler) {
    const open = listOpenAudioIds();
    throw new Error(
      `No audio "${assetId}" is open for editing. ` +
        (open.length > 0
          ? `Open audio assets: ${open.join(", ")}. `
          : "No audio assets are open for editing. ") +
        'Call ui_open_document with type "audio" to open it.'
    );
  }
  return handler;
}

export const whenAudioAgentReady = (
  id: string,
  signal: AbortSignal
): Promise<boolean> => handlers.whenReady(id, () => true, signal);
