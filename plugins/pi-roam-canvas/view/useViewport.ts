import type { CameraChangeMeta, StageHandle } from "@nodetool-ai/canvas-stage";
import { useCallback, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { type Camera, center, type Position, placeCamera, type Size, scenePoint, zoomAt } from "../board/geometry.ts";
import type { BoardPort } from "../board/ports.ts";

type ViewportPort = Pick<BoardPort, "cards" | "camera" | "saveCamera">;

// Keep drag and wheel events off the storage path. A navigation or a grant
// change can dispose the view before the trailing write.
function useSaveCamera(chosen: Camera | null, saveCamera: ViewportPort["saveCamera"]) {
	const saved = useRef<Camera | null>(null);
	const persist = useEffectEvent(() => {
		if (chosen && chosen !== saved.current) {
			saved.current = chosen;
			saveCamera(chosen);
		}
	});
	useLayoutEffect(() => {
		if (!chosen) {
			return;
		}
		const timeout = setTimeout(() => persist(), 180);
		return () => clearTimeout(timeout);
	}, [chosen]);
	useLayoutEffect(() => {
		const flush = () => persist();
		const onVisibility = () => {
			if (document.visibilityState === "hidden") {
				flush();
			}
		};
		window.addEventListener("pagehide", flush);
		document.addEventListener("visibilitychange", onVisibility);
		return () => {
			window.removeEventListener("pagehide", flush);
			document.removeEventListener("visibilitychange", onVisibility);
			flush();
		};
	}, []);
}

export function useViewport({ cards, camera: stored, saveCamera }: ViewportPort) {
	const stageRef = useRef<StageHandle>(null);
	// Pi can hydrate a stored camera after the first paint. The computed
	// framing is provisional until the reader actually changes the view.
	const [provisional, setProvisional] = useState<Camera | null>(null);
	const [chosen, setChosen] = useState<Camera | null>(null);
	const baseline = stored ?? provisional ?? placeCamera(cards, { width: 0, height: 0 });
	const camera = chosen ?? baseline;
	useSaveCamera(chosen, saveCamera);

	const onCameraChange = useCallback((next: Camera, meta: CameraChangeMeta) => {
		if (meta.source === "init") {
			setProvisional(next);
			return;
		}
		setChosen((previous) => (previous === next ? previous : next));
	}, []);

	const update = useCallback((next: Camera) => {
		setChosen((previous) => (previous === next ? previous : next));
		stageRef.current?.setCamera(next);
	}, []);

	const zoom = useCallback(
		(factor: number) => {
			const handle = stageRef.current;
			const current = handle ? handle.getCamera() : camera;
			const size = handle ? handle.getSize() : { width: 0, height: 0 };
			const next = zoomAt(current, factor, center(size));
			if (next !== current) {
				update(next);
			}
		},
		[camera, update],
	);

	const fit = useCallback(() => {
		const handle = stageRef.current;
		if (handle) {
			handle.fitView();
			return;
		}
		update(placeCamera(cards, { width: 0, height: 0 }));
	}, [cards, update]);

	const middle = useCallback(() => {
		const handle = stageRef.current;
		const current = handle ? handle.getCamera() : camera;
		const size = handle ? handle.getSize() : { width: 0, height: 0 };
		return scenePoint(current, center(size));
	}, [camera]);

	const reveal = useCallback(
		(box: Size & Position) => {
			const handle = stageRef.current;
			if (!handle) {
				return;
			}
			const size = handle.getSize();
			if (!size.width || !size.height) {
				return;
			}
			const current = handle.getCamera();
			const pos = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
			const x = current.x + pos.x * current.zoom;
			const y = current.y + pos.y * current.zoom;
			if (x >= 0 && y >= 0 && x <= size.width && y <= size.height) {
				return;
			}
			update({
				zoom: current.zoom,
				x: size.width / 2 - pos.x * current.zoom,
				y: size.height / 2 - pos.y * current.zoom,
			});
		},
		[update],
	);

	return {
		stageRef,
		camera,
		stageCamera: chosen ?? stored,
		onCameraChange,
		zoom,
		fit,
		middle,
		reveal,
	};
}

export type Viewport = ReturnType<typeof useViewport>;
