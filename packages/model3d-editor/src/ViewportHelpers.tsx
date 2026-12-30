/**
 * Editor-only objects drawn in the 3D viewport: camera framing, selection
 * bounds, light icons, the wireframe overlay, ground axes and the studio
 * environment. None of these are children of the editor root, so they are
 * never saved, and `captureView` hides them before rendering a screenshot.
 */
import { memo, useEffect, useMemo, useRef, type CSSProperties, type MutableRefObject } from "react";
import { useTranslation } from "react-i18next";
import * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";
import { Environment } from "@react-three/drei/core/Environment.js";
import { Lightformer } from "@react-three/drei/core/Lightformer.js";
import { Html } from "@react-three/drei/web/Html.js";
import { LightModeIcon, LightbulbIcon, FlashlightOnIcon, VideocamIcon } from "@nodetool-ai/ui/icons";

import { Z_INDEX, cn } from "@nodetool-ai/ui";
import {
  cameraFovForLens,
  depthRange,
  frameRect,
  type CapturePass,
  type FrameRect,
  type ShotSettings
} from "./aiRender.js";
import { fitDistance, followPosition, isOutOfView } from "./cameraFollow.js";

export type ViewPreset = "front" | "back" | "right" | "left" | "top" | "bottom";

export type CameraRequestInput =
  | { kind: "frameAll"; instant?: boolean }
  | { kind: "focus"; uuid: string }
  // Re-target on an object that left the view, keeping the viewing direction
  // and, when the object fits, the distance.
  | { kind: "follow"; uuid: string }
  | { kind: "view"; view: ViewPreset }
  // Return to a saved shot.
  | { kind: "pose"; position: THREE.Vector3Tuple; target: THREE.Vector3Tuple };

/** A camera move; `nonce` makes a repeated request run again. */
export type CameraRequest = CameraRequestInput & { nonce: number };

interface OrbitControlsLike {
  target: THREE.Vector3;
  update: () => void;
}

const isOrbitControlsLike = (obj: unknown): obj is OrbitControlsLike =>
  obj !== null &&
  typeof obj === "object" &&
  "target" in obj &&
  typeof (obj as OrbitControlsLike).update === "function";

const VIEW_DIRECTIONS: Record<ViewPreset, THREE.Vector3> = {
  front: new THREE.Vector3(0, 0, 1),
  back: new THREE.Vector3(0, 0, -1),
  right: new THREE.Vector3(1, 0, 0),
  left: new THREE.Vector3(-1, 0, 0),
  // A pure vertical view puts OrbitControls at its pole, where it flips.
  top: new THREE.Vector3(0, 1, 0.0001).normalize(),
  bottom: new THREE.Vector3(0, -1, 0.0001).normalize()
};

const DEFAULT_DIRECTION = new THREE.Vector3(1, 0.7, 1).normalize();
const TRANSITION_MS = 280;

/** World-space bounding sphere of an object, with a fallback for lights and empties. */
export const objectBounds = (object: THREE.Object3D): THREE.Sphere => {
  object.updateWorldMatrix(true, true);
  const box = new THREE.Box3().setFromObject(object);
  if (box.isEmpty()) {
    const center = object.getWorldPosition(new THREE.Vector3());
    return new THREE.Sphere(center, 1);
  }
  const sphere = box.getBoundingSphere(new THREE.Sphere());
  sphere.radius = Math.max(sphere.radius, 0.05);
  return sphere;
};

const easeInOut = (t: number): number =>
  t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;

interface Transition {
  fromPosition: THREE.Vector3;
  toPosition: THREE.Vector3;
  fromTarget: THREE.Vector3;
  toTarget: THREE.Vector3;
  start: number;
}

interface CameraRigProps {
  root: THREE.Object3D;
  request: CameraRequest | null;
}

/**
 * Moves the camera for frame-all, focus-selection and view-preset requests,
 * easing between poses so the user keeps their orientation.
 */
export const CameraRig = memo(({ root, request }: CameraRigProps) => {
  const { camera, controls, invalidate } = useThree();
  const transition = useRef<Transition | null>(null);

  useEffect(() => {
    if (!request || !(camera instanceof THREE.PerspectiveCamera)) {
      return;
    }
    if (request.kind === "pose") {
      const toPosition = new THREE.Vector3(...request.position);
      const toTarget = new THREE.Vector3(...request.target);
      const distance = toPosition.distanceTo(toTarget);
      camera.near = Math.max(distance / 1000, 0.01);
      camera.far = Math.max(distance * 100, 1000);
      camera.updateProjectionMatrix();
      transition.current = {
        fromPosition: camera.position.clone(),
        toPosition,
        fromTarget: isOrbitControlsLike(controls)
          ? controls.target.clone()
          : toTarget.clone(),
        toTarget,
        start: performance.now()
      };
      invalidate();
      return;
    }
    let sphere: THREE.Sphere;
    if (request.kind === "focus" || request.kind === "follow") {
      const object = root.getObjectByProperty("uuid", request.uuid);
      if (!object) {
        return;
      }
      sphere = objectBounds(object);
    } else {
      const box = new THREE.Box3().setFromObject(root);
      if (box.isEmpty()) {
        sphere = new THREE.Sphere(new THREE.Vector3(), 2);
      } else {
        sphere = box.getBoundingSphere(new THREE.Sphere());
      }
    }
    const target = isOrbitControlsLike(controls)
      ? controls.target.clone()
      : new THREE.Vector3();
    let direction: THREE.Vector3;
    if (request.kind === "view") {
      direction = VIEW_DIRECTIONS[request.view].clone();
    } else if (request.kind === "frameAll" && request.instant) {
      direction = DEFAULT_DIRECTION.clone();
    } else {
      direction = camera.position.clone().sub(target);
      if (direction.lengthSq() < 1e-8) {
        direction = DEFAULT_DIRECTION.clone();
      }
      direction.normalize();
    }
    const toPosition =
      request.kind === "follow"
        ? followPosition(camera, target, sphere)
        : sphere.center
            .clone()
            .add(direction.multiplyScalar(fitDistance(sphere.radius, camera)));
    const distance = toPosition.distanceTo(sphere.center);
    camera.near = Math.max(distance / 1000, 0.01);
    camera.far = Math.max(distance * 100, 1000);
    camera.updateProjectionMatrix();

    if (request.kind === "frameAll" && request.instant) {
      camera.position.copy(toPosition);
      camera.lookAt(sphere.center);
      if (isOrbitControlsLike(controls)) {
        controls.target.copy(sphere.center);
        controls.update();
      }
      transition.current = null;
      invalidate();
      return;
    }
    transition.current = {
      fromPosition: camera.position.clone(),
      toPosition,
      fromTarget: target,
      toTarget: sphere.center.clone(),
      start: performance.now()
    };
    invalidate();
  }, [request, root, camera, controls, invalidate]);

  useFrame(() => {
    const active = transition.current;
    if (!active) {
      return;
    }
    const t = Math.min(1, (performance.now() - active.start) / TRANSITION_MS);
    const k = easeInOut(t);
    camera.position.lerpVectors(active.fromPosition, active.toPosition, k);
    const target = new THREE.Vector3().lerpVectors(
      active.fromTarget,
      active.toTarget,
      k
    );
    if (isOrbitControlsLike(controls)) {
      controls.target.copy(target);
      controls.update();
    } else {
      camera.lookAt(target);
    }
    if (t >= 1) {
      transition.current = null;
    }
  });

  return null;
});
CameraRig.displayName = "CameraRig";

interface FollowSelectionProps {
  object: THREE.Object3D | null;
  /** Changes after every committed edit. */
  tick: number;
  onLeftView: (uuid: string) => void;
}

/**
 * Calls `onLeftView` when a committed edit moved or resized the selected
 * object and its centre is now outside the camera's view. A new selection,
 * or an edit that leaves the bounds unchanged, never moves the camera.
 */
export const FollowSelection = memo(
  ({ object, tick, onLeftView }: FollowSelectionProps) => {
    const { camera } = useThree();
    const last = useRef<{ uuid: string; sphere: THREE.Sphere } | null>(null);

    useEffect(() => {
      if (!object) {
        last.current = null;
        return;
      }
      const sphere = objectBounds(object);
      const previous = last.current;
      last.current = { uuid: object.uuid, sphere };
      if (
        !previous ||
        previous.uuid !== object.uuid ||
        previous.sphere.equals(sphere)
      ) {
        return;
      }
      camera.updateMatrixWorld();
      if (isOutOfView(sphere.center, camera)) {
        onLeftView(object.uuid);
      }
    }, [object, tick, camera, onLeftView]);

    return null;
  }
);
FollowSelection.displayName = "FollowSelection";

interface SelectionBoundsProps {
  object: THREE.Object3D | null;
  color: string;
}

/** Box around the selection, refreshed every frame so gizmo drags follow it. */
export const SelectionBounds = memo(
  ({ object, color }: SelectionBoundsProps) => {
    const helper = useMemo(() => {
      const box = new THREE.Box3();
      const h = new THREE.Box3Helper(box, new THREE.Color(color));
      h.raycast = () => {};
      const material = h.material as THREE.LineBasicMaterial;
      material.depthTest = false;
      material.transparent = true;
      material.opacity = 0.9;
      h.renderOrder = 999;
      return h;
    }, [color]);

    useEffect(
      () => () => {
        helper.geometry.dispose();
        (helper.material as THREE.Material).dispose();
      },
      [helper]
    );

    useFrame(() => {
      if (!object) {
        helper.visible = false;
        return;
      }
      helper.box.setFromObject(object);
      helper.visible = !helper.box.isEmpty();
    });

    return <primitive object={helper} />;
  }
);
SelectionBounds.displayName = "SelectionBounds";

/** Theme colors for the light icons, which render outside the MUI tree. */
export interface GizmoPalette {
  accent: string;
  surface: string;
  border: string;
}

interface LightIconProps {
  light: THREE.Light;
  selected: boolean;
  palette: GizmoPalette;
  onSelect: (uuid: string) => void;
}

const LightIcon = memo(
  ({ light, selected, palette, onSelect }: LightIconProps) => {
    const { t } = useTranslation();
    const group = useRef<THREE.Group>(null);
    const icon = useRef<HTMLDivElement>(null);
    const line = useMemo(() => {
      const geometry = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(),
        new THREE.Vector3(0, 0, -1)
      ]);
      const material = new THREE.LineDashedMaterial({
        color: light.color.clone(),
        dashSize: 0.15,
        gapSize: 0.1,
        transparent: true,
        opacity: 0.8
      });
      const l = new THREE.Line(geometry, material);
      l.raycast = () => {};
      l.computeLineDistances();
      return l;
    }, [light]);

    useEffect(
      () => () => {
        line.geometry.dispose();
        (line.material as THREE.Material).dispose();
      },
      [line]
    );

    const aims =
      light instanceof THREE.DirectionalLight ||
      light instanceof THREE.SpotLight;
    const worldPos = useMemo(() => new THREE.Vector3(), []);
    const targetPos = useMemo(() => new THREE.Vector3(), []);

    useFrame(() => {
      if (!group.current) {
        return;
      }
      light.getWorldPosition(worldPos);
      group.current.position.copy(worldPos);
      const shown = isVisibleInTree(light) && isInScene(light);
      group.current.visible = shown;
      // drei's <Html> ignores the visibility of its parent group, so the icon
      // of a hidden light would stay on screen and clickable.
      if (icon.current) {
        icon.current.style.visibility = shown ? "visible" : "hidden";
        // The icon is memoized on the light object, so a color edit or its
        // undo does not re-render it. Follow the color here.
        const hex = `#${light.color.getHexString()}`;
        if (icon.current.dataset.color !== hex) {
          icon.current.dataset.color = hex;
          icon.current.style.color = hex;
        }
      }
      if (aims) {
        const aimed = light as THREE.DirectionalLight | THREE.SpotLight;
        aimed.target.getWorldPosition(targetPos);
        const dir = targetPos.sub(worldPos);
        const length =
          light instanceof THREE.SpotLight && light.distance > 0
            ? light.distance
            : 1.5;
        dir.normalize().multiplyScalar(length);
        const positions = line.geometry.getAttribute(
          "position"
        ) as THREE.BufferAttribute;
        positions.setXYZ(1, dir.x, dir.y, dir.z);
        positions.needsUpdate = true;
        line.computeLineDistances();
        (line.material as THREE.LineDashedMaterial).color.copy(light.color);
      }
    });

    const Icon =
      light instanceof THREE.DirectionalLight
        ? LightModeIcon
        : light instanceof THREE.SpotLight
          ? FlashlightOnIcon
          : LightbulbIcon;
    const color = `#${light.color.getHexString()}`;

    return (
      <group ref={group}>
        {aims && <primitive object={line} />}
        <Html
          zIndexRange={[Z_INDEX.raised, Z_INDEX.base]}
          className="nt-model3d-gizmo-html"
        >
          <div
            ref={icon}
            role="button"
            tabIndex={-1}
            aria-label={t("i18n-next38.lightGizmo.select", {
              name: light.name || light.type
            })}
            title={light.name || light.type}
            onPointerDown={(e) => {
              e.stopPropagation();
              onSelect(light.uuid);
            }}
            className={cn(
              "nt-model3d-gizmo-icon",
              selected && "nt-model3d-gizmo-icon--selected"
            )}
            style={
              {
                "--nt-model3d-gizmo-color": color,
                "--nt-model3d-gizmo-bg": palette.surface,
                "--nt-model3d-gizmo-ring": selected
                  ? palette.accent
                  : palette.border
              } as CSSProperties
            }
          >
            <Icon fontSize="small" />
          </div>
        </Html>
      </group>
    );
  }
);
LightIcon.displayName = "LightIcon";

const isInScene = (object: THREE.Object3D): boolean => {
  let node: THREE.Object3D | null = object;
  while (node.parent) {
    node = node.parent;
  }
  return node instanceof THREE.Scene;
};

interface LightGizmosProps {
  root: THREE.Object3D;
  tick: number;
  selectedUuid: string | null;
  palette: GizmoPalette;
  onSelect: (uuid: string) => void;
}

/** Clickable icons for every light, with a dashed line along its direction. */
export const LightGizmos = memo(
  ({ root, tick, selectedUuid, palette, onSelect }: LightGizmosProps) => {
    const lights = useMemo(() => {
      void tick;
      const found: THREE.Light[] = [];
      root.traverse((node) => {
        if (node instanceof THREE.Light) {
          found.push(node);
        }
      });
      return found;
    }, [root, tick]);

    return (
      <>
        {lights.map((light) => (
          <LightIcon
            key={light.uuid}
            light={light}
            selected={light.uuid === selectedUuid}
            palette={palette}
            onSelect={onSelect}
          />
        ))}
      </>
    );
  }
);
LightGizmos.displayName = "LightGizmos";

/** How far in front of a scene camera its frustum outline is drawn. */
const CAMERA_FRUSTUM_DEPTH = 0.8;

/** The outline of a camera's view: four edges from the eye and the far frame. */
const frustumPoints = (camera: THREE.Camera): THREE.Vector3[] => {
  const lens = camera instanceof THREE.PerspectiveCamera ? camera : null;
  const halfHeight = lens
    ? Math.tan(THREE.MathUtils.degToRad(lens.fov) / 2) * CAMERA_FRUSTUM_DEPTH
    : CAMERA_FRUSTUM_DEPTH / 2;
  const halfWidth = halfHeight * (lens ? lens.aspect : 1);
  const corners = [
    new THREE.Vector3(-halfWidth, halfHeight, -CAMERA_FRUSTUM_DEPTH),
    new THREE.Vector3(halfWidth, halfHeight, -CAMERA_FRUSTUM_DEPTH),
    new THREE.Vector3(halfWidth, -halfHeight, -CAMERA_FRUSTUM_DEPTH),
    new THREE.Vector3(-halfWidth, -halfHeight, -CAMERA_FRUSTUM_DEPTH)
  ];
  const eye = new THREE.Vector3();
  return corners.flatMap((corner, index) => [
    eye,
    corner,
    corner,
    corners[(index + 1) % corners.length]
  ]);
};

interface CameraIconProps {
  camera: THREE.Camera;
  selected: boolean;
  palette: GizmoPalette;
  onSelect: (uuid: string) => void;
}

const CameraIcon = memo(
  ({ camera, selected, palette, onSelect }: CameraIconProps) => {
    const { t } = useTranslation();
    const group = useRef<THREE.Group>(null);
    const icon = useRef<HTMLDivElement>(null);
    const lines = useMemo(() => {
      const segments = new THREE.LineSegments(
        new THREE.BufferGeometry().setFromPoints(frustumPoints(camera)),
        new THREE.LineBasicMaterial({ transparent: true, opacity: 0.9 })
      );
      segments.raycast = () => {};
      return segments;
    }, [camera]);
    const lensKey = useRef("");

    useEffect(
      () => () => {
        lines.geometry.dispose();
        (lines.material as THREE.Material).dispose();
      },
      [lines]
    );

    useFrame(() => {
      if (!group.current) {
        return;
      }
      camera.updateWorldMatrix(true, false);
      camera.matrixWorld.decompose(
        group.current.position,
        group.current.quaternion,
        group.current.scale
      );
      // The outline keeps its size whatever scale the camera node carries.
      group.current.scale.set(1, 1, 1);
      const shown = isVisibleInTree(camera) && isInScene(camera);
      group.current.visible = shown;
      if (icon.current) {
        icon.current.style.visibility = shown ? "visible" : "hidden";
      }
      // The icon is memoized on the camera object, so a lens edit or its undo
      // does not re-render it. Follow the lens here.
      const key =
        camera instanceof THREE.PerspectiveCamera
          ? `${camera.fov}:${camera.aspect}`
          : "";
      if (key !== lensKey.current) {
        lensKey.current = key;
        lines.geometry.setFromPoints(frustumPoints(camera));
      }
      (lines.material as THREE.LineBasicMaterial).color.set(
        selected ? palette.accent : palette.border
      );
    });

    return (
      <group ref={group}>
        <primitive object={lines} />
        <Html
          zIndexRange={[Z_INDEX.raised, Z_INDEX.base]}
          className="nt-model3d-gizmo-html"
        >
          <div
            ref={icon}
            role="button"
            tabIndex={-1}
            aria-label={t("i18n-next38.lightGizmo.select", {
              name: camera.name || camera.type
            })}
            title={camera.name || camera.type}
            onPointerDown={(e) => {
              e.stopPropagation();
              onSelect(camera.uuid);
            }}
            className={cn(
              "nt-model3d-gizmo-icon",
              selected && "nt-model3d-gizmo-icon--selected"
            )}
            style={
              {
                "--nt-model3d-gizmo-color": palette.accent,
                "--nt-model3d-gizmo-bg": palette.surface,
                "--nt-model3d-gizmo-ring": selected
                  ? palette.accent
                  : palette.border
              } as CSSProperties
            }
          >
            <VideocamIcon fontSize="small" />
          </div>
        </Html>
      </group>
    );
  }
);
CameraIcon.displayName = "CameraIcon";

/** A clickable icon and a view outline for every camera saved in the scene. */
export const CameraGizmos = memo(
  ({ root, tick, selectedUuid, palette, onSelect }: LightGizmosProps) => {
    const cameras = useMemo(() => {
      void tick;
      const found: THREE.Camera[] = [];
      root.traverse((node) => {
        if (node instanceof THREE.Camera) {
          found.push(node);
        }
      });
      return found;
    }, [root, tick]);

    return (
      <>
        {cameras.map((camera) => (
          <CameraIcon
            key={camera.uuid}
            camera={camera}
            selected={camera.uuid === selectedUuid}
            palette={palette}
            onSelect={onSelect}
          />
        ))}
      </>
    );
  }
);
CameraGizmos.displayName = "CameraGizmos";

interface WireframeOverlayProps {
  root: THREE.Object3D;
  tick: number;
  color: string;
}

/** Draws every mesh's triangle edges on top of the shaded view. */
export const WireframeOverlay = memo(
  ({ root, tick, color }: WireframeOverlayProps) => {
    // `tick` changes on every gizmo drag frame. Rebuild the edge geometry only
    // when a mesh or its geometry changed, not on every move.
    const meshSignature = useMemo(() => {
      void tick;
      const parts: string[] = [];
      root.traverse((node) => {
        if (node instanceof THREE.Mesh) {
          parts.push(`${node.id}:${node.geometry.id}`);
        }
      });
      return parts.join(",");
    }, [root, tick]);
    const group = useMemo(() => new THREE.Group(), []);
    const pairs = useRef<{ mesh: THREE.Mesh; lines: THREE.LineSegments }[]>([]);
    const material = useMemo(
      () =>
        new THREE.LineBasicMaterial({
          color: new THREE.Color(color),
          transparent: true,
          opacity: 0.35,
          depthWrite: false
        }),
      [color]
    );

    useEffect(() => {
      void meshSignature;
      const next: { mesh: THREE.Mesh; lines: THREE.LineSegments }[] = [];
      root.traverse((node) => {
        if (node instanceof THREE.Mesh) {
          const lines = new THREE.LineSegments(
            new THREE.WireframeGeometry(node.geometry),
            material
          );
          lines.matrixAutoUpdate = false;
          lines.raycast = () => {};
          next.push({ mesh: node, lines });
          group.add(lines);
        }
      });
      pairs.current = next;
      return () => {
        for (const { lines } of next) {
          group.remove(lines);
          lines.geometry.dispose();
        }
      };
    }, [root, meshSignature, group, material]);

    useEffect(() => () => material.dispose(), [material]);

    useFrame(() => {
      for (const { mesh, lines } of pairs.current) {
        lines.matrix.copy(mesh.matrixWorld);
        lines.matrixWorld.copy(mesh.matrixWorld);
        lines.visible = isVisibleInTree(mesh);
      }
    });

    return <primitive object={group} />;
  }
);
WireframeOverlay.displayName = "WireframeOverlay";

/** Whether the object and every ancestor are visible. */
export const isVisibleInTree = (object: THREE.Object3D): boolean => {
  let node: THREE.Object3D | null = object;
  while (node) {
    if (!node.visible) {
      return false;
    }
    node = node.parent;
  }
  return true;
};

interface GroundAxesProps {
  xColor: string;
  zColor: string;
}

/** Red X and blue Z lines through the origin, as in most DCC tools. */
export const GroundAxes = memo(({ xColor, zColor }: GroundAxesProps) => {
  const lines = useMemo(() => {
    // As far as the grid fades out. The line is split into short segments:
    // a single long segment that crosses behind the camera is dropped
    // entirely by some GL implementations.
    const extent = 50;
    const segments = 100;
    const make = (to: THREE.Vector3, color: string) => {
      const points: THREE.Vector3[] = [];
      for (let i = 0; i <= segments; i += 1) {
        points.push(to.clone().multiplyScalar((i / segments) * 2 - 1));
      }
      const geometry = new THREE.BufferGeometry().setFromPoints(points);
      const line = new THREE.Line(
        geometry,
        new THREE.LineBasicMaterial({
          color: new THREE.Color(color),
          transparent: true,
          opacity: 0.65
        })
      );
      line.raycast = () => {};
      // Drawn after the transparent grid so the grid does not cover it.
      line.renderOrder = 1;
      return line;
    };
    return [
      make(new THREE.Vector3(extent, 0, 0), xColor),
      make(new THREE.Vector3(0, 0, extent), zColor)
    ];
  }, [xColor, zColor]);

  useEffect(
    () => () => {
      for (const line of lines) {
        line.geometry.dispose();
        (line.material as THREE.Material).dispose();
      }
    },
    [lines]
  );

  return (
    <>
      {lines.map((line) => (
        <primitive key={line.uuid} object={line} />
      ))}
    </>
  );
});
GroundAxes.displayName = "GroundAxes";

/**
 * Image-based lighting built from a few area lights rendered once into an
 * environment map. Unlike a drei preset it needs no network, so the editor
 * lights models the same way offline and in the desktop app.
 */
export const StudioEnvironment = memo(() => (
  <Environment resolution={256} frames={1}>
    <Lightformer intensity={2} position={[0, 5, -9]} scale={[10, 10, 1]} />
    <Lightformer
      intensity={1.5}
      position={[-5, 1, -1]}
      rotation-y={Math.PI / 2}
      scale={[20, 2, 1]}
    />
    <Lightformer
      intensity={1.5}
      position={[5, 1, -1]}
      rotation-y={-Math.PI / 2}
      scale={[20, 2, 1]}
    />
    <Lightformer
      intensity={0.8}
      position={[0, 6, 0]}
      rotation-x={Math.PI / 2}
      scale={[10, 10, 1]}
    />
    <Lightformer form="ring" intensity={0.6} position={[0, 2, 8]} scale={4} />
  </Environment>
));
StudioEnvironment.displayName = "StudioEnvironment";

interface ShotLensRigProps {
  shot: ShotSettings;
}

/**
 * Sets the camera's field of view so the shot frame shows the chosen lens,
 * and recomputes it when the viewport is resized. A free lens restores the
 * editor's own field of view.
 */
export const ShotLensRig = memo(({ shot }: ShotLensRigProps) => {
  const { camera, size, invalidate } = useThree();
  useEffect(() => {
    if (!(camera instanceof THREE.PerspectiveCamera)) {
      return;
    }
    const frame = frameRect(size.width, size.height, shot.aspect);
    const fov = cameraFovForLens(
      shot.lens,
      size.height > 0 ? frame.height / size.height : 1
    );
    if (Math.abs(camera.fov - fov) > 1e-6) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
      invalidate();
    }
  }, [camera, size.width, size.height, shot.aspect, shot.lens, invalidate]);
  return null;
});
ShotLensRig.displayName = "ShotLensRig";

export interface CaptureHandles {
  gl: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.Camera;
}

interface CaptureBridgeProps {
  targetRef: MutableRefObject<CaptureHandles | null>;
}

/**
 * Publishes the live renderer, scene and camera from inside the Canvas to a
 * ref the editor owns, so `captureView` can render a screenshot on demand.
 */
export const CaptureBridge = ({ targetRef }: CaptureBridgeProps) => {
  const { gl, scene, camera } = useThree();
  useEffect(() => {
    targetRef.current = { gl, scene, camera };
    return () => {
      targetRef.current = null;
    };
  }, [gl, scene, camera, targetRef]);
  return null;
};

/**
 * Render the editor root alone: the grid, gizmos and helpers are hidden for
 * the frame, and a solid background replaces the transparent canvas.
 *
 * `depth` and `normal` swap every material for a depth or normal material
 * for that one frame. Depth is drawn with near and far planes fitted to the
 * scene, nearer surfaces brighter, on a black background.
 *
 * `crop`, in drawing-buffer pixels, returns only that part of the frame.
 */
export const captureModelOnly = (
  handles: CaptureHandles,
  root: THREE.Object3D,
  background: THREE.Color,
  pass: CapturePass = "shaded",
  crop?: FrameRect
): string => {
  const { gl, scene, camera } = handles;
  const hidden: THREE.Object3D[] = [];
  for (const child of scene.children) {
    if (child !== root && !(child instanceof THREE.Light) && child.visible) {
      child.visible = false;
      hidden.push(child);
    }
  }
  const previousBackground = scene.background;
  const previousOverride = scene.overrideMaterial;
  const projection =
    camera instanceof THREE.PerspectiveCamera ||
    camera instanceof THREE.OrthographicCamera
      ? camera
      : null;
  const previousPlanes = projection
    ? { near: projection.near, far: projection.far }
    : null;
  let override: THREE.Material | null = null;
  if (pass === "depth") {
    override = new THREE.MeshDepthMaterial();
    scene.background = new THREE.Color(0x000000);
    const range = depthRange(new THREE.Box3().setFromObject(root), camera);
    if (projection && range) {
      projection.near = range.near;
      projection.far = range.far;
      projection.updateProjectionMatrix();
    }
  } else if (pass === "normal") {
    override = new THREE.MeshNormalMaterial();
    // The normal of a surface facing the camera, so empty space reads as flat.
    scene.background = new THREE.Color(0.5, 0.5, 1);
  } else {
    scene.background = background;
  }
  scene.overrideMaterial = override;
  try {
    gl.render(scene, camera);
    const canvas = gl.domElement;
    if (
      !crop ||
      (crop.width === canvas.width && crop.height === canvas.height)
    ) {
      return canvas.toDataURL("image/png");
    }
    const cropped = document.createElement("canvas");
    cropped.width = crop.width;
    cropped.height = crop.height;
    const context = cropped.getContext("2d");
    if (!context) {
      throw new Error("The viewport capture could not be cropped.");
    }
    context.drawImage(
      canvas,
      crop.x,
      crop.y,
      crop.width,
      crop.height,
      0,
      0,
      crop.width,
      crop.height
    );
    return cropped.toDataURL("image/png");
  } finally {
    scene.overrideMaterial = previousOverride;
    override?.dispose();
    if (projection && previousPlanes) {
      projection.near = previousPlanes.near;
      projection.far = previousPlanes.far;
      projection.updateProjectionMatrix();
    }
    scene.background = previousBackground;
    for (const child of hidden) {
      child.visible = true;
    }
  }
};
