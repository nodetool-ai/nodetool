import type { CanvasPoint } from "./gestures.js";
import { boundsOf, intersects, type Rect } from "./layout.js";

export interface Camera {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

export interface Size {
  readonly width: number;
  readonly height: number;
}

export interface ZoomLimits {
  readonly minZoom: number;
  readonly maxZoom: number;
  /** Manual zoom-out floor so overview fitView does not jump during zoomAt. */
  readonly interactiveMinZoom?: number;
}

export interface FitCameraOptions {
  readonly minZoom?: number;
  readonly maxZoom?: number;
  readonly marginPx?: number;
  readonly paddingRatio?: number;
}

const DEFAULT_VIEWPORT_MARGIN_PX = 160;
const DEFAULT_FIT_MIN_ZOOM = 0.00001;
const DEFAULT_FIT_MAX_ZOOM = 1;
const DEFAULT_FIT_MARGIN_PX = 40;
const MAX_PADDING_RATIO = 0.45;

export function scenePoint(camera: Camera, point: Readonly<CanvasPoint>): CanvasPoint {
  return {
    x: (point.x - camera.x) / camera.zoom,
    y: (point.y - camera.y) / camera.zoom
  };
}

export function screenPoint(camera: Camera, point: Readonly<CanvasPoint>): CanvasPoint {
  return {
    x: point.x * camera.zoom + camera.x,
    y: point.y * camera.zoom + camera.y
  };
}

/**
 * Zoom around `cursor` while keeping the scene point under the cursor fixed.
 * Guards non-finite and non-positive factors, and honors `interactiveMinZoom`
 * without jumping an overview that was fitted below the manual zoom floor.
 */
export function zoomAt(
  camera: Camera,
  factor: number,
  cursor: Readonly<CanvasPoint>,
  limits: ZoomLimits
): Camera {
  if (
    !Number.isFinite(factor) ||
    factor <= 0 ||
    !Number.isFinite(cursor.x) ||
    !Number.isFinite(cursor.y) ||
    !Number.isFinite(camera.x) ||
    !Number.isFinite(camera.y) ||
    !Number.isFinite(camera.zoom) ||
    camera.zoom <= 0 ||
    !Number.isFinite(limits.minZoom) ||
    !Number.isFinite(limits.maxZoom) ||
    limits.minZoom <= 0 ||
    limits.maxZoom < limits.minZoom
  ) {
    return camera;
  }

  const interactive =
    limits.interactiveMinZoom !== undefined && Number.isFinite(limits.interactiveMinZoom)
      ? Math.min(limits.maxZoom, limits.interactiveMinZoom)
      : limits.minZoom;
  // An overview may start below the manual limit. Zoom in from there without a jump.
  const floor = Math.max(limits.minZoom, Math.min(interactive, camera.zoom));
  const zoom = Math.max(floor, Math.min(limits.maxZoom, camera.zoom * factor));
  if (zoom === camera.zoom) {
    return camera;
  }

  const point = scenePoint(camera, cursor);
  return {
    x: cursor.x - point.x * zoom,
    y: cursor.y - point.y * zoom,
    zoom
  };
}

/** Keep the same margin in screen pixels at every zoom level. */
export function inViewport(
  camera: Camera,
  size: Size,
  marginPx = DEFAULT_VIEWPORT_MARGIN_PX
): (box: Rect) => boolean {
  if (
    !Number.isFinite(size.width) ||
    !Number.isFinite(size.height) ||
    size.width <= 0 ||
    size.height <= 0 ||
    !Number.isFinite(camera.x) ||
    !Number.isFinite(camera.y) ||
    !Number.isFinite(camera.zoom) ||
    camera.zoom <= 0
  ) {
    return () => true;
  }

  const { zoom } = camera;
  const origin = scenePoint(camera, { x: 0, y: 0 });
  const area: Rect = {
    x: origin.x,
    y: origin.y,
    width: size.width / zoom,
    height: size.height / zoom
  };
  const margin = Number.isNaN(marginPx) ? 0 : marginPx / zoom;
  return (box) => intersects(box, area, margin);
}

/** Fit pre-resolved board-absolute rectangles into the viewport. */
export function placeCamera(
  rects: readonly Rect[],
  size: Size,
  options?: FitCameraOptions
): Camera {
  const minZoom =
    options?.minZoom !== undefined && Number.isFinite(options.minZoom) && options.minZoom > 0
      ? options.minZoom
      : DEFAULT_FIT_MIN_ZOOM;
  const rawMaxZoom =
    options?.maxZoom !== undefined && Number.isFinite(options.maxZoom) && options.maxZoom > 0
      ? options.maxZoom
      : DEFAULT_FIT_MAX_ZOOM;
  const maxZoom = Math.max(minZoom, rawMaxZoom);
  const defaultZoom = Math.max(minZoom, Math.min(maxZoom, 1));

  if (!Number.isFinite(size.width) || !Number.isFinite(size.height)) {
    return { x: 0, y: 0, zoom: defaultZoom };
  }
  if (size.width <= 0 || size.height <= 0) {
    return { x: size.width / 2, y: size.height / 2, zoom: defaultZoom };
  }

  const finiteRects = rects.filter(
    (rect) =>
      Number.isFinite(rect.x) &&
      Number.isFinite(rect.y) &&
      Number.isFinite(rect.width) &&
      Number.isFinite(rect.height)
  );
  const bounds = boundsOf(finiteRects);
  if (!bounds) {
    return { x: size.width / 2, y: size.height / 2, zoom: defaultZoom };
  }
  if (!Number.isFinite(bounds.width) || !Number.isFinite(bounds.height)) {
    return { x: size.width / 2, y: size.height / 2, zoom: minZoom };
  }

  let availWidth: number;
  let availHeight: number;
  if (options?.paddingRatio !== undefined && Number.isFinite(options.paddingRatio)) {
    const ratio = Math.max(0, Math.min(MAX_PADDING_RATIO, options.paddingRatio));
    availWidth = size.width * (1 - 2 * ratio);
    availHeight = size.height * (1 - 2 * ratio);
  } else if (options?.marginPx !== undefined && Number.isFinite(options.marginPx)) {
    const marginX = Math.max(0, Math.min(options.marginPx, size.width * MAX_PADDING_RATIO));
    const marginY = Math.max(0, Math.min(options.marginPx, size.height * MAX_PADDING_RATIO));
    availWidth = size.width - 2 * marginX;
    availHeight = size.height - 2 * marginY;
  } else {
    const margin = Math.min(DEFAULT_FIT_MARGIN_PX, size.width / 5, size.height / 5);
    availWidth = size.width - 2 * margin;
    availHeight = size.height - 2 * margin;
  }

  const scaleX = bounds.width > 0 ? availWidth / bounds.width : maxZoom;
  const scaleY = bounds.height > 0 ? availHeight / bounds.height : maxZoom;
  const zoom = Math.max(minZoom, Math.min(maxZoom, scaleX, scaleY));
  return {
    x: size.width / 2 - (bounds.x + bounds.width / 2) * zoom,
    y: size.height / 2 - (bounds.y + bounds.height / 2) * zoom,
    zoom
  };
}
