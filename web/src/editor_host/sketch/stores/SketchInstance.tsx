import React, { useEffect, useState } from "react";
import { createInstanceHook } from "@nodetool-ai/editor-kit/instanceStoreHook";
import {
  createSketchInstance as createInstance, SketchProvider as InstanceProvider, useOptionalSketchInstance,
  type SketchInstance, type SketchStore, type SketchSessionState, type SketchSessionStoreApi,
  type SketchCanvasRefState, type LayerWorkflowBinding
} from "@nodetool-ai/sketch-editor/session";
import { modelKindForBinding, useLastModelStore } from "../../../stores/lastModelStore";
import { WebEditorHostProvider } from "../../webEditorHost";

export type { SketchInstance, SketchCanvasRefState, SketchSessionState, SketchStore };
export { createSketchStore, createSketchCanvasRefStore, createSketchSessionStore,
  hydrateSketchStore, SKETCH_ZOOM_MIN, SKETCH_ZOOM_MAX } from "@nodetool-ai/sketch-editor/session";

export function createSketchInstance(): SketchInstance {
  return createInstance((kind, model) => {
    const bucket = modelKindForBinding(kind);
    if (bucket) {
      useLastModelStore.getState().remember(bucket, model);
    }
  });
}

// The application dispatches global commands to the focused tab. React
// callbacks and jobs capture their provider's instance before doing any work.
const focused: SketchInstance[] = [];
let fallback: SketchInstance | undefined;

export function getActiveSketchInstance(): SketchInstance {
  return focused.at(-1) ?? (fallback ??= createSketchInstance());
}

export function useSketchInstance(): SketchInstance {
  return useOptionalSketchInstance() ?? getActiveSketchInstance();
}

export function SketchProvider({ active = true, instance, children }: {
  active?: boolean;
  instance?: SketchInstance;
  children: React.ReactNode;
}): React.ReactElement {
  const [created] = useState(() => instance ?? createSketchInstance());
  const current = instance ?? created;
  useEffect(() => {
    if (!active) {
      return;
    }
    focused.push(current);
    return () => {
      const index = focused.lastIndexOf(current);
      if (index >= 0) {
        focused.splice(index, 1);
      }
    };
  }, [active, current]);
  return (
    <WebEditorHostProvider>
      <InstanceProvider instance={current}>{children}</InstanceProvider>
    </WebEditorHostProvider>
  );
}

export const useSketchStore = createInstanceHook<SketchStore>(
  () => useSketchInstance().editor,
  () => getActiveSketchInstance().editor
);
export const useSketchSessionStore = createInstanceHook<SketchSessionState>(
  () => useSketchInstance().session,
  () => getActiveSketchInstance().session
);
export const useSketchCanvasRefStore = createInstanceHook<SketchCanvasRefState>(
  () => useSketchInstance().canvasRef,
  () => getActiveSketchInstance().canvasRef
);
export const useSketchSessionStoreApi = (): SketchSessionStoreApi => useSketchInstance().session;
export const useLayerBinding = (layerId: string | null | undefined): LayerWorkflowBinding | undefined =>
  useSketchSessionStore((state) => layerId ? state.bindings[layerId] : undefined);
