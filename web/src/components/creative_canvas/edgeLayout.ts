/**
 * Shared relationship visibility and arrow path planning consumed by both
 * `<CanvasEdgesLayer>` on screen and `canvasCapture.ts` for agent captures.
 */

import { arrowGeometry, type Rect } from "./layout";
import type { CanvasRelationship, GenerationRequest } from "./types";

export interface PlannedEdge {
  readonly rel: CanvasRelationship;
  readonly history: boolean;
  readonly selected: boolean;
  readonly start: { readonly x: number; readonly y: number };
  readonly control: { readonly x: number; readonly y: number };
  readonly end: { readonly x: number; readonly y: number };
  readonly labelPos: { readonly x: number; readonly y: number };
  readonly path: string;
  readonly label: string | undefined;
}

/**
 * Returns the IDs of secondary results in each generation request (every
 * surviving slot after the first). `derived_from` edges targeting these items
 * stay hidden until either endpoint is selected.
 */
export const computeLaterResults = (
  requests: readonly Pick<GenerationRequest, "slotIds">[] | undefined,
  visibleById:
    | ReadonlySet<string>
    | ReadonlyMap<string, unknown>
    | Readonly<Record<string, unknown>>
): Set<string> => {
  const ids = new Set<string>();
  if (!requests) {
    return ids;
  }
  const has = (id: string): boolean => {
    if (visibleById instanceof Set || visibleById instanceof Map) {
      return visibleById.has(id);
    }
    return (visibleById as Readonly<Record<string, unknown>>)[id] !== undefined;
  };
  for (const request of requests) {
    let sawFirst = false;
    for (const id of request.slotIds) {
      if (has(id)) {
        if (sawFirst) {
          ids.add(id);
        } else {
          sawFirst = true;
        }
      }
    }
  }
  return ids;
};

export interface PlanVisibleEdgesOptions {
  readonly relationships: readonly CanvasRelationship[];
  readonly absoluteRects: ReadonlyMap<string, Rect>;
  readonly selectedItemIds: ReadonlySet<string>;
  readonly laterResults: ReadonlySet<string>;
  readonly selectedEdgeIds?: ReadonlySet<string>;
}

/**
 * Computes the visible relationships and their quadratic Bézier arrow paths.
 * Matches `<CanvasEdgesLayer>` and `canvasCapture.ts` so provenance
 * (`derived_from`) and annotation arrows agree on screen and in captures.
 */
export const planVisibleEdges = ({
  relationships,
  absoluteRects,
  selectedItemIds,
  laterResults,
  selectedEdgeIds
}: PlanVisibleEdgesOptions): PlannedEdge[] => {
  const planned: PlannedEdge[] = [];
  for (const rel of relationships) {
    const sourceRect = absoluteRects.get(rel.source);
    const targetRect = absoluteRects.get(rel.target);
    if (!sourceRect || !targetRect) {
      continue;
    }
    const history = rel.type === "derived_from";
    const endpointSelected =
      selectedItemIds.has(rel.source) || selectedItemIds.has(rel.target);
    const visible =
      !history || endpointSelected || !laterResults.has(rel.target);
    if (!visible) {
      continue;
    }
    const selected = !history && Boolean(selectedEdgeIds?.has(rel.id));
    const { start, control, end, label: labelPos } = arrowGeometry(
      sourceRect,
      targetRect,
      history ? 0 : undefined
    );
    const path = `M ${start.x} ${start.y} Q ${control.x} ${control.y} ${end.x} ${end.y}`;
    const label = !history || endpointSelected ? rel.label : undefined;
    planned.push({
      rel,
      history,
      selected,
      start,
      control,
      end,
      labelPos,
      path,
      label
    });
  }
  return planned;
};
