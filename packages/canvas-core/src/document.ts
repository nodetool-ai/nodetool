import type { CanvasDocument } from "./types.js";

export const emptyDocument = (id: string, projectId?: string): CanvasDocument => ({
  id,
  title: "Untitled canvas",
  revision: 0,
  projectId,
  updatedAt: new Date().toISOString(),
  items: [],
  relationships: [],
  requests: [],
  tags: {},
  nextTag: 1,
  viewport: { x: 0, y: 0, zoom: 1 }
});
