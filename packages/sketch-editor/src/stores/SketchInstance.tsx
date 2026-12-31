import {
  createContext,
  useContext,
  useState,
  type ReactElement,
  type ReactNode
} from "react";
import { useStoreWithEqualityFn } from "zustand/traditional";

import { createEditingInstance } from "@nodetool-ai/editor-kit/liveSession";
import type { DocumentSyncController } from "@nodetool-ai/editor-kit/documentSync";
import type { LayerWorkflowBinding } from "@nodetool-ai/image-editor";
import { createLazyLeashState } from "../components/painting/lazyLeashState.js";
import { createToolHandlers } from "../components/tools/index.js";
import type { SketchAttachment } from "../attachSketch.js";
import {
  createSketchStore,
  type SketchStore,
  type SketchStoreApi
} from "../components/state/useSketchStore.js";
import {
  createSketchSessionStore,
  type RememberModel,
  type SketchSessionState,
  type SketchSessionStoreApi
} from "./SketchSessionStore.js";
import {
  createSketchCanvasRefStore,
  type SketchCanvasRefState,
  type SketchCanvasRefStoreApi
} from "./SketchCanvasRefStore.js";

export interface SketchInstance {
  readonly viewId: string;
  editor: SketchStoreApi;
  leash: ReturnType<typeof createLazyLeashState>;
  getToolHandler: ReturnType<typeof createToolHandlers>;
  session: SketchSessionStoreApi;
  canvasRef: SketchCanvasRefStoreApi;
  live: SketchAttachment | null;
  documentSync: { current: DocumentSyncController | null };
  unsavedEdits: { current: boolean };
  hydrating: { current: boolean };
}

export function createSketchInstance(remember?: RememberModel): SketchInstance {
  const editor = createSketchStore();
  return {
    viewId: createEditingInstance(),
    editor,
    getToolHandler: createToolHandlers(editor),
    leash: createLazyLeashState(),
    session: createSketchSessionStore(remember),
    canvasRef: createSketchCanvasRefStore(),
    live: null,
    documentSync: { current: null },
    unsavedEdits: { current: false },
    hydrating: { current: false }
  };
}

/** Clear transient canvas data before a caller-owned instance loads a different document. */
export function resetSketchInstance(instance: SketchInstance): void {
  instance.unsavedEdits.current = false;
  instance.editor.setState(instance.editor.getInitialState(), true);
  instance.session.getState().reset();
  instance.canvasRef.getState().clearGetters();
  instance.leash.clear();
  instance.getToolHandler = createToolHandlers(instance.editor);
}

const SketchContext = createContext<SketchInstance | null>(null);

export function SketchProvider({
  instance,
  children
}: {
  readonly instance?: SketchInstance;
  readonly children: ReactNode;
}): ReactElement {
  const [created] = useState(() => instance ?? createSketchInstance());
  return (
    <SketchContext.Provider value={instance ?? created}>
      {children}
    </SketchContext.Provider>
  );
}

export function useOptionalSketchInstance(): SketchInstance | null {
  return useContext(SketchContext);
}

export function useSketchInstance(): SketchInstance {
  const instance = useOptionalSketchInstance();
  if (!instance) {
    throw new Error("Mount the sketch inside SketchProvider.");
  }
  return instance;
}

export function useSketchStore<T>(
  select: (state: SketchStore) => T,
  equal?: (a: T, b: T) => boolean
): T {
  return useStoreWithEqualityFn(useSketchInstance().editor, select, equal);
}

export function useSketchSessionStore<T>(
  select: (state: SketchSessionState) => T,
  equal?: (a: T, b: T) => boolean
): T {
  return useStoreWithEqualityFn(useSketchInstance().session, select, equal);
}

export function useSketchSessionStoreApi(): SketchSessionStoreApi {
  return useSketchInstance().session;
}

export function useLayerBinding(
  layerId: string | null | undefined
): LayerWorkflowBinding | undefined {
  return useSketchSessionStore((state) =>
    layerId ? state.bindings[layerId] : undefined
  );
}

export function useSketchCanvasRefStore<T>(
  select: (state: SketchCanvasRefState) => T
): T {
  return useSketchInstance().canvasRef(select);
}
