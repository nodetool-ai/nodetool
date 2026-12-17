/**
 * Zustand store holding the active Studio Make conversation, draft,
 * attachments, and selected generation presets.
 *
 * Keeping the thread in a module store instead of local component state means
 * navigating to Library, Account, or the full-screen Storyboard editor and
 * returning to Make preserves the conversation intact.
 */

import { create } from "zustand";

export interface StudioDraftAttachment {
  id: string;
  name: string;
  previewUrl: string;
  file?: File;
  assetId?: string;
}

export type StudioThreadEntry =
  | {
      id: string;
      kind: "me";
      text: string;
      attachments: StudioDraftAttachment[];
      presetIds?: string[];
    }
  | { id: string; kind: "note"; text: string }
  | {
      id: string;
      kind: "plan";
      boardId: string;
      title: string;
      prompt: string;
      formatId: string;
      expectedShotCount: number;
      durationSec: number;
      autoDirectShotCount?: number;
    }
  | {
      id: string;
      kind: "images";
      title: string;
      prompt: string;
      requestIds: string[];
      submitError: string | null;
      presetIds?: string[];
    };

export interface StudioConversation {
  title: string;
  entries: StudioThreadEntry[];
}

interface StudioMakeState {
  conversation: StudioConversation | null;
  draft: string;
  attachments: StudioDraftAttachment[];
  presetIds: string[];
  pickedExample: string | null;
  setConversation: (
    next:
      | StudioConversation
      | null
      | ((prev: StudioConversation | null) => StudioConversation | null)
  ) => void;
  setDraft: (draft: string) => void;
  setAttachments: (
    next:
      | StudioDraftAttachment[]
      | ((prev: StudioDraftAttachment[]) => StudioDraftAttachment[])
  ) => void;
  setPresetIds: (
    next: string[] | ((prev: string[]) => string[])
  ) => void;
  setPickedExample: (id: string | null) => void;
  reset: () => void;
}

export const useStudioMakeStore = create<StudioMakeState>((set) => ({
  conversation: null,
  draft: "",
  attachments: [],
  presetIds: [],
  pickedExample: null,
  setConversation: (next) =>
    set((state) => ({
      conversation:
        typeof next === "function" ? next(state.conversation) : next
    })),
  setDraft: (draft) => set({ draft }),
  setAttachments: (next) =>
    set((state) => ({
      attachments:
        typeof next === "function" ? next(state.attachments) : next
    })),
  setPresetIds: (next) =>
    set((state) => ({
      presetIds: typeof next === "function" ? next(state.presetIds) : next
    })),
  setPickedExample: (pickedExample) => set({ pickedExample }),
  reset: () =>
    set({
      conversation: null,
      draft: "",
      attachments: [],
      presetIds: [],
      pickedExample: null
    })
}));
