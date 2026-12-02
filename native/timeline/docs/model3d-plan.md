# Native Timeline 3D Clip Support — Implementation Plan

Related design docs:
- [3D Clips on the Timeline](../../../docs/plans/3d-timeline-clips.md) (web and protocol specification)
- [Blockout 3D](../../../docs/plans/blockout-3d.md) (free camera, camera move presets, reference passes)
- [Typed Document](typed-document.md) (zero-JSON internal model rules)
- [Native C++ and Qt Rules](../../AGENTS.md) (ownership, threads, RAII)

## Goal

Render, animate, composite, and edit `model3d` clips natively in `native/timeline-player` and `native/timeline` with visual parity to [render3d-core.ts](../../../packages/video-nodes/src/nodes/model3d/render3d-core.ts) and [Model3DLayerSource.ts](../../../web/src/components/timeline/preview/Model3DLayerSource.ts).

## Architectural Decisions

- **D1. `model3d` clips on `video` and `overlay` tracks, not a new track type.**
  Matches [3d-timeline-clips.md](../../../docs/plans/3d-timeline-clips.md#d1-a-model3d-clip-not-a-3d-track). A 3D clip outputs a raster frame into `PreviewCompositor` and inherits effects, masks, mattes, transitions, groups, and drop rules on `video` and `overlay` tracks.
- **D2. Keep separate from `native/game`.**
  `native/timeline-player/src/render3d/` is self-contained and does not link `native/game`. The game renderer on `nodetool-flow-provider` is actively refactoring (`#8093`, `#8094`) and optimizes for 120 Hz opaque HDR multi-entity scenes with strict game-asset admission, CSM shadows, PMREM sky IBL, decals, particles, bloom, and SMAA. Timeline `model3d` clips need a forgiving viewer for arbitrary user and AI-generated GLBs (`EXT_meshopt_compression`, `KHR_materials_unlit`, `emissiveTexture`, `occlusionTexture`, `TANGENT`, glTF `cameras`, `CUBICSPLINE`) with transparent premultiplied RGBA output and `beauty`/`clay`/`depth`/`normal` parity passes.
- **D3. `cgltf` + `meshoptimizer` + direct Qt 6.12 `QRhi`.**
  Avoid `QtQuick3D` (`QQuick3DViewport` owns its own scene graph and render loop, complicating deterministic offscreen compositing and `depth`/`normal`/`clay` passes). Use single-header `cgltf` for glTF 2.0/GLB parsing, `meshoptimizer` for `EXT_meshopt_compression`, and direct `QRhi` shaders compiled via `qt_add_shaders` inside `nodetool_timeline_decode`.
- **D4. Ownership, threading, and typed schema compliance.**
  Parse GLB bytes and decode embedded textures on a background worker thread into immutable `std::shared_ptr<const LoadedModel3d>` (shared only between the model cache and active `Model3dSource` instances). Own all `QRhiBuffer`, `QRhiTexture`, `QRhiSampler`, `QRhiGraphicsPipeline`, and `QRhiRenderTarget` objects via `std::unique_ptr` on the render thread and retire replaced targets through `RetireQueue`. Read `model3dStyle` strictly through typed `schema::ClipModel3DStyle` fields with no raw JSON reads or new global mutable state.

## What Already Exists in Native

| Layer | Status | Location |
|---|---|---|
| Protocol & C++ schema | Done | `MediaType::Model3d` in [TimelineTypes.h](../../timeline-player/src/model/TimelineTypes.h#L84), typed `ClipModel3DCamera`, `ClipModel3DAnimation`, `ClipModel3DStyle` in [TimelineSchema.h](../../timeline-player/src/model/generated/TimelineSchema.h) |
| Scene evaluation & cap | Done | [SceneEval.cpp](../../timeline-player/src/preview/SceneEval.cpp#L1256-L1265) emits `kind = "model3d"` and enforces `kMaxModel3dLayers = 2` (`model3d_layer_cap`) |
| 11 camera animation channels | Done | [Animation.h](../../timeline-player/src/scene/Animation.h#L76-L78), [Animation.cpp](../../timeline-player/src/scene/Animation.cpp#L242-L253) (`cameraAzimuth`, `cameraElevation`, `cameraZoom`, `cameraFov`, `cameraPosX/Y/Z`, `cameraTargetX/Y/Z`, `cameraRoll`) |
| Keyframes & Effect Controls | Partial | Orbit/FOV/Zoom rows exist in [Keyframes.cpp](../../timeline/src/edit/keyframes/Keyframes.cpp#L147-L154) and [EffectControlsModel.js](../../timeline/qml/effectcontrols/EffectControlsModel.js#L25-L26). Free-camera rows (`cameraPos`, `cameraTarget`, `cameraRoll`) are not yet exposed in UI |
| Drop & default clip creation | Done | [AssetClip.cpp](../../timeline/src/assets/AssetClip.cpp#L15-L45) creates `model3d` clips with default `model3dStyle` |
| Document edit & diff | Done | [DocumentEdit.cpp](../../timeline/src/model/DocumentEdit.cpp#L225), [DocumentDiff.cpp](../../timeline/src/model/DocumentDiff.cpp#L164) |
| 3D rendering, source, inspector, viewport drag | Missing | No `render3d` module, no `registerLayerSource("model3d", ...)`, no `Model3dStyleSection.qml`, no viewport camera overlay |

## Implementation Phases

### Phase 1 — glTF/GLB Loader, Camera Math, and Pose Evaluation (CPU, Zero GPU)

Build a pure C++20 CPU layer inside `native/timeline-player/src/render3d/` (linked into `nodetool_timeline_scene` or a dedicated static library `nodetool_timeline_render3d_cpu` with no Qt GUI/RHI dependency so headless tests run everywhere):

1. **Vendor dependencies** under `native/timeline-player/third_party/`:
   - `cgltf` (single-header MIT)
   - `meshoptimizer` decoder sources (`EXT_meshopt_compression` fallback + vertex/index decode)
2. **`GltfLoader.{h,cpp}`**:
   - Load `.glb` / `.gltf` from local file or byte buffer with strict bounds checks (vertex, index, node, and texture pixel caps).
   - Extract meshes/primitives (`POSITION`, `NORMAL`, `TANGENT`, `TEXCOORD_0`, `COLOR_0`, `JOINTS_0`, `WEIGHTS_0`), PBR materials (`baseColorFactor`, `metallicFactor`, `roughnessFactor`, `emissiveFactor`, `KHR_materials_emissive_strength`, `KHR_materials_unlit`, `alphaMode`, `alphaCutoff`, `doubleSided`, texture refs + samplers + `KHR_texture_transform`), embedded images (`PNG`/`JPEG`/`WebP` decoded via `QImageReader` off the render thread), node hierarchy with names, glTF `cameras` (perspective + orthographic), skins (`joints`, `inverseBindMatrices`), and animations (`STEP`, `LINEAR`, `CUBICSPLINE` for `translation`, `rotation`, `scale`).
   - Compute tight local/world bounding box and bounding sphere (matching Three.js `Box3`/`Sphere` framing).
   - Expose metadata (`animationNames`, `cameraNames`, `bounds`) for the Inspector and camera math.
3. **`PoseEvaluator.{h,cpp}`**:
   - Evaluate one named animation (`clipName`) or all animations when `clipName` is empty, at absolute `sourceTimeSec * animation.speed`, with `loop` wrap or clamp to duration.
   - Compute world node matrices and skin joint matrices with zero per-frame heap allocations (reusable scratch buffers).
4. **`CameraMath.{h,cpp}`**:
   - Port `resolveModel3DCamera`, `orbitCameraToFree`, `model3dFreeCameraBasis`, `computeFreeClipPlanes`, `focalLengthMmToFovDeg`, and `fovDegToFocalLengthMm` from [packages/timeline/src/model3d.ts](../../../packages/timeline/src/model3d.ts) and [render3d-core.ts](../../../packages/video-nodes/src/nodes/model3d/render3d-core.ts).
   - Fold all 11 animated channels from `AnimationSample` onto `schema::ClipModel3DStyle::camera`.
5. **Verification**:
   - `tst_render3d_cpu`: unit tests covering GLB loading, meshopt decompression, bounding sphere, orbit/scene/free camera matrices (matching TypeScript reference outputs to `1e-5`), and `STEP`/`LINEAR`/`CUBICSPLINE` animation + skinning evaluation.

### Phase 2 — `QRhi` Renderer, `Model3dSource`, and Hook Registration

Wire live GPU 3D rendering into `PreviewCompositor`:

1. **`FrameContext` extension** in [LayerSource.h](../../timeline-player/src/preview/LayerSource.h#L69-L75):
   - Add `QRhiCommandBuffer* cb = nullptr` to `FrameContext` and pass `cb` from [PreviewCompositor.cpp](../../timeline-player/src/preview/PreviewCompositor.cpp#L1261-L1270) before the compositor opens its main render pass.
2. **Shaders** under `native/timeline-player/src/render3d/shaders/` (compiled via `qt_add_shaders` in [native/timeline-player/CMakeLists.txt](../../timeline-player/CMakeLists.txt)):
   - `model3d.vert`: static + optional GPU skinning (`JOINTS_0`, `WEIGHTS_0` + joint matrix UBO/SSBO), outputs world position, view-space normal, UV, vertex color.
   - `model3d_beauty.frag`: Cook-Torrance GGX metallic-roughness PBR + unlit path + normal map (matching Three.js `normalScale.y` derivative convention when `TANGENT` is absent) + `emissiveTexture` + `occlusionTexture` + `alphaMode` (`OPAQUE`/`MASK`/`BLEND`) + premultiplied alpha output + linear-to-sRGB / neutral tone mapping matching `render3d-core.ts`.
   - `model3d_clay.frag`: mid-grey `#8c8c8c` matte material under the active light rig.
   - `model3d_depth.frag`: linear camera-space distance normalized over the camera-aligned bounding-box depth range (near white, far black, transparent or black empty space).
   - `model3d_normal.frag`: view-space normals mapped via `n * 0.5 + 0.5` (transparent or `(0.5, 0.5, 1.0)` empty space).
3. **`Model3dRenderer.{h,cpp}`** (render thread only):
   - Lighting rigs for `studio`, `soft`, and `flat` scaled by `lightIntensity`, matching `render3d-core.ts` light directions, colors, and intensities.
   - Offscreen `RGBA8` (premultiplied) + `D24`/`D32F` target with MSAA resolve (matching preview resolution, resized lazily with old targets handed to `RetireQueue`).
   - Two subpasses/draw lists: opaque front-to-back, then `BLEND` meshes back-to-front.
   - Frame-result cache keyed on `(modelGeneration, poseTimeSec, foldedCamera, lighting, lightIntensity, background, pass, targetSize)` so scrubbing or playing a static 3D clip does zero GPU redraws.
4. **`Model3dSource.{h,cpp}`** (`: public LayerSource`):
   - Resolves the clip's asset path (and checks `bake` hash validity: if a fresh baked video asset exists, `SceneEval` plays it as a video layer instead).
   - Loads GLB asynchronously via a bounded worker pool (never blocks `frameAt()`). Returns `LayerFrame::Format::None` until ready, then renders on demand and returns `LayerFrame::Format::Rgba8Premultiplied` with `flipV = rhi->isYUpInFramebuffer()`.
   - Caches uploaded GPU geometry/textures per asset ID with an explicit memory cap and LRU eviction on the render thread.
5. **Registration** (`Render3dRegistrations.{h,cpp}`):
   - Register `registerLayerSource("model3d", ...)` and a layer decorator (attaching folded camera + active pass to `ActiveLayer`) from [StandardHooks.cpp](../../timeline-player/src/preview/StandardHooks.cpp), mirroring [Render2dRegistrations.cpp](../../timeline-player/src/render2d/Render2dRegistrations.cpp).
6. **Verification**:
   - `tst_render3d_gpu`: renders synthetic GLB fixtures (textured PBR cube, unlit quad, alpha-mask/blend planes, skinned rigged mesh) across `beauty`, `clay`, `depth`, and `normal` passes and verifies transparent alpha compositing, resize retirement, and cache hits.

### Phase 3 — Native Inspector, Free-Camera Keyframes, and Camera Move Presets

Expose full 3D clip editing in `native/timeline`:

1. **Inspector section** ([TimelineInspector.qml](../../timeline/qml/Inspector/TimelineInspector.qml) + new `Model3dStyleSection.qml`):
   - Shown when the selected clip has `mediaType === "model3d"`.
   - Uses only `NodeTool.UiPrimitives` controls (checked by `check_design.py`).
   - Controls:
     - Camera mode selector (`Orbit`, `Scene`, `Free`) with mode-preserving conversion (`orbitCameraToFree`) when switching `Orbit -> Free`.
     - Orbit controls: Azimuth, Elevation, Zoom, FOV / Focal Length (mm), Target Offset (X/Y/Z), Reset Camera.
     - Scene controls: glTF Camera dropdown (populated from loaded model metadata).
     - Free controls: Position (X/Y/Z), Target (X/Y/Z), Roll, FOV / Focal Length (mm), and Camera Move preset picker (Pan, Tilt, Orbit, Push In, Truck, Crane, Pedestal, Zoom, Dolly Zoom, Dutch).
     - Animation controls: Clip dropdown (All / named glTF clips), Loop toggle, Speed.
     - Look controls: Lighting (`Studio`, `Soft`, `Flat`), Light Intensity, Background (`Transparent` toggle + solid color picker), Reference pass selector (`Beauty`, `Clay`, `Depth`, `Normal`) for preview/reference clips.
2. **Free-camera keyframe rows**:
   - Extend [Keyframes.cpp](../../timeline/src/edit/keyframes/Keyframes.cpp) and [EffectControlsModel.js](../../timeline/qml/effectcontrols/EffectControlsModel.js) with `cameraPosition`, `cameraTarget`, and `cameraRoll` rows when `camera.mode === "free"`.
   - Port pure camera-move curve generator from [packages/timeline/src/model3dCameraMoves.ts](../../../packages/timeline/src/model3dCameraMoves.ts) into `native/timeline/src/edit/` so applying a move writes exact keyframes through `DocumentEdit`.
3. **Metadata bridge**:
   - Expose loaded model's `animationNames`, `cameraNames`, and `bounds` to QML via a lightweight typed controller (read-only snapshot updated when async GLB load finishes).
4. **Verification**:
   - `tst_model3dinspector`: QML + C++ tests for all inspector edits, undo/redo, mode switch conversion, camera move preset keyframe generation, `check_design.py`, and JSON ratchets.

### Phase 4 — Viewport Camera Manipulation

Enable direct camera orbiting and free-camera steering in the preview monitor:

1. **New `native/timeline/qml/Preview/Model3dCameraOverlay.qml`** hosted alongside [TransformGizmoOverlay.qml](../../timeline/qml/Preview/TransformGizmoOverlay.qml) in [PreviewArea.qml](../../timeline/qml/Preview/PreviewArea.qml):
   - Active when a `model3d` clip is selected and the user toggles 3D Camera tool (or holds Alt/Option while dragging on the monitor).
   - **Orbit mode**: left-drag adjusts `azimuthDeg` / `elevationDeg`, Shift+drag or middle-drag adjusts `targetOffset`, wheel/pinch adjusts `zoom`.
   - **Free mode**: drag orbits look-at or rotates yaw/pitch, middle/Shift drag trucks/pedestals, wheel dollies forward/back.
   - Coalesces drag updates into a single undo command on release and writes to keyframes when the camera row is keyed at the playhead.
2. **Verification**:
   - `tst_model3dcamera`: gesture tests verifying azimuth/elevation/zoom/free-camera drag math, single undo entry per drag, and keyframe insertion at playhead.

### Phase 5 — Clip Thumbnails and Bake Workflow Polish

1. **Clip thumbnails**:
   - Render a small cached offscreen still (frame 0 or clip in-point) for `model3d` clips in [ClipBody.qml](../../timeline/qml/Tracks/ClipBody.qml) so 3D clips show their model instead of a blank placeholder.
2. **Bake state indicator**:
   - Show a compact icon indicator on `model3d` clips when a fresh Blender `bake` video is active vs live 3D preview (stale or unbaked), and keep the server-side bake trigger accessible from the inspector/context menu.
3. **Drag-and-drop & asset refresh**:
   - Verify `.glb`/`.gltf` drop onto `video` and `overlay` tracks and asset replacement invalidates the GPU model cache cleanly.

### Phase 6 — Cross-Host Visual Parity & Performance Verification

1. **Visual parity tests**:
   - Compare native `QRhi` outputs against headless `render3d-core.ts` PNG references across representative GLB fixtures (`studio`/`soft`/`flat`, `orbit`/`scene`/`free`, `beauty`/`clay`/`depth`/`normal`, transparent vs solid background, animated skinning).
   - Record PSNR thresholds (target >= 30 dB for PBR beauty, >= 38 dB for clay/depth/normal, exact alpha silhouette match).
2. **Performance budgets**:
   - Add a `model3d` scenario to `check_perf.py` measuring steady playback FPS (target >= 60 fps at 1080p for a 50k-triangle animated GLB), static-frame cache hit cost (< 0.1 ms), and zero UI-thread stalls during async GLB decode.
3. **Ratchets and sanitizers**:
   - Verify zero new raw-JSON/design-lint violations and clean ASan/UBSan runs on `tst_render3d_cpu`.

## MVP Cutline

- **MVP (Phases 1–3)**: Full playback, scrubbing, glTF animation/skinning, transparent compositing, all 4 passes, all 11 camera channels, and the native Inspector.
- **Follow-up (Phases 4–6)**: Direct viewport camera dragging, clip thumbnails, bake badge, and automated PSNR parity benchmarks.
