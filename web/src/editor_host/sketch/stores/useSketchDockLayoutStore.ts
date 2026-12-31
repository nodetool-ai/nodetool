import { useMemo } from "react";
import type { StoreApi } from "zustand";

import useAuth from "../../../stores/useAuth";
import { createDockLayoutStoreCache } from "../../../stores/dock/browserDockLayoutStores";
import type { DockLayoutState } from "../../../stores/dock/DockLayoutStore";
import { sketchDockLayoutModel } from "@nodetool-ai/sketch-editor/session";

export const getSketchDockLayoutStore = createDockLayoutStoreCache(sketchDockLayoutModel);

/** The signed-in user's sketch dock layout, shared by every open sketch editor. */
export function useSketchDockLayoutStore(): StoreApi<DockLayoutState> {
  const userId = useAuth((state) => state.user?.id ?? null);
  return useMemo(() => getSketchDockLayoutStore(userId), [userId]);
}
