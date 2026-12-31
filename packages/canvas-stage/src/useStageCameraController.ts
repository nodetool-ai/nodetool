/**
 * Camera state synchronization, viewport sizing, eased API transitions,
 * coordinate conversions, fitView, and non-passive wheel zoom/pan handling.
 */

import {
  type MutableRefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from "react";
import {
  type Camera,
  placeCamera,
  scenePoint,
  screenPoint,
  type Size,
  type ZoomLimits,
  zoomAt
} from "@nodetool-ai/canvas-core/camera";
import type { CanvasPoint } from "@nodetool-ai/canvas-core/gestures";
import type { Rect } from "@nodetool-ai/canvas-core/layout";
import { hasInteractiveOptOut, isInsideViewport } from "./interactive.js";
import type {
  CameraChangeMeta,
  CameraTransitionOptions,
  FitViewOptions,
  StagePort
} from "./types.js";
import {
  type CameraAnimation,
  camerasEqual,
  prefersReducedMotion,
  type StageMutableRefs,
  WHEEL_END_DEBOUNCE_MS
} from "./stageGestureTypes.js";

export interface UseStageCameraControllerOptions {
  readonly port: StagePort;
  readonly refs: StageMutableRefs;
  readonly resolvedAbsRects: ReadonlyMap<string, Rect>;
  readonly zoomLimits: ZoomLimits;
}

export interface UseStageCameraControllerResult {
  readonly size: Size;
  readonly sizeRef: MutableRefObject<Size>;
  readonly camera: Camera;
  readonly cameraRef: MutableRefObject<Camera>;
  readonly applyCamera: (next: Camera, meta: CameraChangeMeta) => void;
  readonly cancelCameraAnimation: () => boolean;
  readonly endWheelGesture: (emitEnd: boolean) => void;
  readonly setCameraWithOptions: (target: Camera, options?: CameraTransitionOptions) => void;
  readonly screenToCanvas: (clientPoint: CanvasPoint) => CanvasPoint;
  readonly canvasToScreen: (canvasPoint: CanvasPoint) => CanvasPoint;
  readonly fitView: (options?: FitViewOptions) => void;
}

export function useStageCameraController(
  options: UseStageCameraControllerOptions
): UseStageCameraControllerResult {
  const { port, refs, resolvedAbsRects, zoomLimits } = options;

  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  const sizeRef = useRef(size);
  sizeRef.current = size;

  const [localCamera, setLocalCamera] = useState<Camera | null>(port.camera);
  const prevPropCameraRef = useRef<Camera | null>(port.camera);
  const prevEffectCameraRef = useRef<Camera | null>(port.camera);
  const lastEmittedCameraRef = useRef<Camera | null>(null);
  const initEmittedRef = useRef(false);
  const cameraAnimRef = useRef<CameraAnimation | null>(null);
  const wheelActiveRef = useRef(false);
  const wheelTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const endWheelGesture = useCallback(
    (emitEnd: boolean) => {
      if (wheelTimerRef.current !== null) {
        clearTimeout(wheelTimerRef.current);
        wheelTimerRef.current = null;
      }
      if (wheelActiveRef.current) {
        wheelActiveRef.current = false;
        if (emitEnd && refs.mountedRef.current) {
          refs.portRef.current.onCameraChange?.(cameraRef.current, {
            source: "user",
            phase: "end"
          });
        }
      }
    },
    [refs]
  );

  if (!camerasEqual(prevPropCameraRef.current, port.camera)) {
    prevPropCameraRef.current = port.camera;
    if (port.camera !== null && !camerasEqual(localCamera, port.camera)) {
      setLocalCamera(port.camera);
    }
  }

  const propCameraX = port.camera?.x;
  const propCameraY = port.camera?.y;
  const propCameraZoom = port.camera?.zoom;

  useLayoutEffect(() => {
    const nextPropCamera: Camera | null =
      propCameraX !== undefined && propCameraY !== undefined && propCameraZoom !== undefined
        ? { x: propCameraX, y: propCameraY, zoom: propCameraZoom }
        : null;
    const prevEffectCamera = prevEffectCameraRef.current;
    prevEffectCameraRef.current = nextPropCamera;
    if (
      nextPropCamera !== null &&
      !camerasEqual(nextPropCamera, prevEffectCamera) &&
      !camerasEqual(nextPropCamera, lastEmittedCameraRef.current)
    ) {
      if (cameraAnimRef.current) {
        if (typeof cancelAnimationFrame === "function") {
          cancelAnimationFrame(cameraAnimRef.current.rafId);
        }
        cameraAnimRef.current = null;
      }
      endWheelGesture(false);
    }
  }, [endWheelGesture, propCameraX, propCameraY, propCameraZoom]);

  const fallbackCamera = useMemo(() => {
    const rects = Array.from(resolvedAbsRects.values());
    return placeCamera(rects, size, {
      minZoom: zoomLimits.minZoom,
      maxZoom: Math.min(1, zoomLimits.maxZoom)
    });
  }, [resolvedAbsRects, size, zoomLimits]);

  const camera: Camera = localCamera ?? port.camera ?? fallbackCamera;
  const cameraRef = useRef(camera);
  cameraRef.current = camera;

  // Freeze initial computed framing once viewport has non-zero dimensions and port.camera is null.
  useLayoutEffect(() => {
    if (
      !initEmittedRef.current &&
      localCamera === null &&
      port.camera === null &&
      size.width > 0 &&
      size.height > 0
    ) {
      initEmittedRef.current = true;
      setLocalCamera(fallbackCamera);
      port.onCameraChange?.(fallbackCamera, { source: "init", phase: "end" });
    }
  }, [fallbackCamera, localCamera, port, size.height, size.width]);

  // Viewport ResizeObserver.
  useLayoutEffect(() => {
    const el = refs.viewportRef.current;
    if (!el) {
      return;
    }
    const measure = () => {
      const nextWidth = el.clientWidth;
      const nextHeight = el.clientHeight;
      setSize((prev) =>
        prev.width === nextWidth && prev.height === nextHeight
          ? prev
          : { width: nextWidth, height: nextHeight }
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [refs]);

  const applyCamera = useCallback(
    (next: Camera, meta: CameraChangeMeta) => {
      cameraRef.current = next;
      lastEmittedCameraRef.current = next;
      setLocalCamera(next);
      refs.portRef.current.onCameraChange?.(next, meta);
    },
    [refs]
  );

  const cancelCameraAnimation = useCallback((): boolean => {
    const anim = cameraAnimRef.current;
    if (!anim) {
      return false;
    }
    if (typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(anim.rafId);
    }
    cameraAnimRef.current = null;
    return true;
  }, []);

  useEffect(() => {
    return () => {
      cancelCameraAnimation();
      endWheelGesture(false);
    };
  }, [cancelCameraAnimation, endWheelGesture]);

  const setCameraWithOptions = useCallback(
    (target: Camera, transition?: CameraTransitionOptions) => {
      cancelCameraAnimation();
      endWheelGesture(false);
      const duration = transition?.duration ?? 0;
      if (
        !Number.isFinite(duration) ||
        duration <= 0 ||
        prefersReducedMotion() ||
        typeof requestAnimationFrame !== "function"
      ) {
        applyCamera(target, { source: "api", phase: "end" });
        return;
      }
      const from = cameraRef.current;
      const startTime = typeof performance !== "undefined" ? performance.now() : Date.now();
      refs.portRef.current.onCameraChange?.(from, { source: "api", phase: "start" });

      const step = (now: number) => {
        if (!refs.mountedRef.current) {
          cameraAnimRef.current = null;
          return;
        }
        const elapsed = Math.max(0, now - startTime);
        const t = Math.min(1, elapsed / duration);
        const eased = 1 - (1 - t) ** 3;
        if (t >= 1) {
          cameraAnimRef.current = null;
          applyCamera(target, { source: "api", phase: "end" });
          return;
        }
        const next: Camera = {
          x: from.x + (target.x - from.x) * eased,
          y: from.y + (target.y - from.y) * eased,
          zoom: from.zoom + (target.zoom - from.zoom) * eased
        };
        applyCamera(next, { source: "api", phase: "move" });
        const rafId = requestAnimationFrame(step);
        cameraAnimRef.current = { rafId, from, to: target, startTime, duration };
      };
      const rafId = requestAnimationFrame(step);
      cameraAnimRef.current = { rafId, from, to: target, startTime, duration };
    },
    [applyCamera, cancelCameraAnimation, endWheelGesture, refs]
  );

  const screenToCanvas = useCallback(
    (clientPoint: CanvasPoint): CanvasPoint => {
      const rect = refs.viewportRef.current?.getBoundingClientRect();
      return scenePoint(cameraRef.current, {
        x: clientPoint.x - (rect?.left ?? 0),
        y: clientPoint.y - (rect?.top ?? 0)
      });
    },
    [refs]
  );

  const canvasToScreen = useCallback(
    (canvasPoint: CanvasPoint): CanvasPoint => {
      const rect = refs.viewportRef.current?.getBoundingClientRect();
      const local = screenPoint(cameraRef.current, canvasPoint);
      return {
        x: local.x + (rect?.left ?? 0),
        y: local.y + (rect?.top ?? 0)
      };
    },
    [refs]
  );

  const fitView = useCallback(
    (fitOptions?: FitViewOptions) => {
      const items = refs.resolvedItemsRef.current;
      const absRects = refs.resolvedAbsRectsRef.current;
      const idFilter = fitOptions?.ids ? new Set(fitOptions.ids) : null;
      const rects: Rect[] = [];
      for (const item of items) {
        if (idFilter && !idFilter.has(item.id)) {
          continue;
        }
        const rect = absRects.get(item.id);
        if (rect) {
          rects.push(rect);
        }
      }
      const limits = refs.zoomLimitsRef.current;
      const target = placeCamera(rects, sizeRef.current, {
        minZoom: limits.minZoom,
        maxZoom: fitOptions?.maxZoom ?? Math.min(1, limits.maxZoom),
        paddingRatio: fitOptions?.padding,
        marginPx: fitOptions?.marginPx
      });
      setCameraWithOptions(target, { duration: fitOptions?.duration });
    },
    [refs, setCameraWithOptions]
  );

  // Non-passive wheel listener for smooth zoom/pan and nested wheel opt-out.
  useEffect(() => {
    const el = refs.viewportRef.current;
    if (!el) {
      return;
    }
    const onWheel = (event: WheelEvent) => {
      if (!isInsideViewport(el, event.target)) {
        return;
      }
      if (!event.ctrlKey && !event.metaKey && hasInteractiveOptOut(event.target, "wheel", el)) {
        return;
      }
      event.preventDefault();
      const interruptedAnimation = cancelCameraAnimation();
      const rect = el.getBoundingClientRect();
      const cursor: CanvasPoint = {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top
      };
      const factor = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1;
      const current = cameraRef.current;
      const next: Camera =
        event.ctrlKey || event.metaKey
          ? zoomAt(
              current,
              Math.exp((-event.deltaY * factor) / 250),
              cursor,
              refs.zoomLimitsRef.current
            )
          : {
              ...current,
              x: current.x - event.deltaX * factor,
              y: current.y - event.deltaY * factor
            };
      const changed = !camerasEqual(current, next);
      if (changed || interruptedAnimation) {
        if (!wheelActiveRef.current) {
          wheelActiveRef.current = true;
          refs.portRef.current.onCameraChange?.(current, { source: "user", phase: "start" });
        }
        if (changed) {
          applyCamera(next, { source: "user", phase: "move" });
        }
        if (wheelTimerRef.current !== null) {
          clearTimeout(wheelTimerRef.current);
        }
        wheelTimerRef.current = setTimeout(() => {
          wheelTimerRef.current = null;
          if (wheelActiveRef.current) {
            wheelActiveRef.current = false;
            if (refs.mountedRef.current) {
              refs.portRef.current.onCameraChange?.(cameraRef.current, {
                source: "user",
                phase: "end"
              });
            }
          }
        }, WHEEL_END_DEBOUNCE_MS);
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
      endWheelGesture(false);
    };
  }, [applyCamera, cancelCameraAnimation, endWheelGesture, refs]);

  return {
    size,
    sizeRef,
    camera,
    cameraRef,
    applyCamera,
    cancelCameraAnimation,
    endWheelGesture,
    setCameraWithOptions,
    screenToCanvas,
    canvasToScreen,
    fitView
  };
}
