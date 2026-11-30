# Native Game Rendering and Animation Design

This document defines the target 3D rendering pipeline, skeletal animation
architecture, GPU cache policy, and 2D renderer design for `native/game/src/render/`.

Related docs:

- [Native Game Engine Architecture](ARCHITECTURE.md)
- [Component System Specification](COMPONENT_SYSTEM.md)
- [Quality, Testing, and Verification](QUALITY_AND_TESTING.md)
- [Native Game Contributor Rules](../AGENTS.md)

## 1. Multi-Backend QRhi Architecture

- All desktop rendering runs through Qt 6.12 `QRhi` (Metal on macOS, Vulkan
  and OpenGL on Linux, D3D11/D3D12, Vulkan, and OpenGL on Windows) hosted
  inside `GameViewport` (`QQuickRhiItem`).
- Simulation never touches GPU objects. Simulation publishes an immutable
  `std::shared_ptr<const schema::NativeFrame>` to `FrameMailbox`, and the render
  thread reads `latestTyped()` in `GameViewportRenderer::synchronize()` and
  submits commands in `render()`.
- Documents with an authored `scene.environment` use `Scene3D`. Documents
  without an environment retain the fixed non-environment fallback renderer in
  `native/game/src/render/GameViewport.cpp`.
- All files under `native/game/src/render/` are JSON-free. Render passes accept
  typed `schema::NativeGameDocument`, `schema::NativeFrame3D` / `NativeFrame2D`,
  and `schema::NativeGameEnvironment3D` structs and return typed `RenderReport`,
  `SkyReport3D`, `PostFXReport3D`, and `HudLayout3D` values (`RenderReport`
  exposes typed `drawCalls` and `entitiesRendered`, while pass-specific counts
  live in `report.extras` as `schema::OpaqueJson`).
- Shaders cross-compile offline via Qt `qsb` (`qt_add_shaders`) into SPIR-V,
  MSL, HLSL, and GLSL 300 es / 330 variants packaged into Qt resources (backend
  GPU drivers still compile MSL, GLSL, or DXBC/DXIL pipelines at runtime).

## 2. Target 3D Render Pipeline (One File Per Pass)

`Scene3D.cpp` currently orchestrates shadows, sky, PBR opaque, transparent,
decals, particles, post-processing, and HUD inside one monolithic file. The
target design decomposes `Scene3D` into explicit pass modules (one file per
pass, with declared input textures, output targets, and uniform layouts)
matching the render graph below (`#8094`).

```mermaid
flowchart LR
    P01["01. ShadowPass\n2-4 CSM + local casters\n(Target: spot maps, PCSS)"] --> P02["02. Prepass (Target)\nReverse-Z D32, Normals, EntityID"]
    P02 --> P03["03. GtaoPass (Target)\nCompute horizon + 5x5 denoise"]
    P03 --> P04["04. ForwardPbrPass\nGGX + IBL + PCF + height fog\n(Target: PCSS)"]
    P04 --> P05["05. SkyboxPass\nProcedural / color sky\n(Target: HDRI cubemap, post-opaque order)"]
    P05 --> P06["06. DecalPass\nProjected world-space batches"]
    P06 --> P07["07. TransparentPass\nBack-to-front + depth fade + particles"]
    P07 --> P08["08. BloomPass\nCurrent: 5-level Gaussian\n(Target: NaN-safe 13-tap down / tent up)"]
    P08 --> P09["09. TonemapPass\nAgX -> sRGB\n(Target: ACES / Neutral)"]
    P09 --> P10["10. AntialiasPass\nSMAA\n(Target: FXAA)"]
    P10 --> P11["11. OverlayAndHudPass\nScreen HUD\n(Target: Editor grid/gizmos/outlines)"]
```

### Target Render Targets

| Target | Format | Purpose | Status |
|---|---|---|---|
| Scene color | `RGBA16F` | Linear HDR lighting, reflections, transparents, particles | Active (`Scene3D`) |
| Depth | `D32F` Reverse-Z | High far-plane precision, eliminates z-fighting on large levels | Target (currently standard Z) |
| View normals | `RGBA16F` | Feeds compute GTAO and screen-space effects | Target |
| Entity ID | `R32_UINT` | Exact GPU pixel picking and selection outlines in `game-editor` | Target |
| Ambient occlusion | `R8` | Compute GTAO output sampled in `ForwardPbrPass` | Target |
| Final display | `RGBA8` | Post-tonemap/AA output blitted to swapchain or QQuick item | Active (`PostFX3D`) |

### Per-Pass Contracts and Priority Upgrades

1. **Shadows (`ShadowPass`):**
   - Active: texel-snapped directional cascades (2–4 splits, 512/1024/2048 px),
     bounded local shadow casters (up to 4), and 5-tap Vogel-disk PCF.
   - Target: spot light shadow maps, PCSS soft penumbra, and skinned shadow
     draws using the GPU joint-palette shader (`VSMainSkinned`).
2. **Depth / Normal / Entity-ID Prepass (`Prepass`, Target):**
   - Renders opaque static and skinned geometry first to eliminate overdraw in
     the PBR pass, populate Reverse-Z depth and view-space normals for GTAO, and
     write `R32_UINT` entity indices for zero-raycast editor picking and
     selection outlines.
3. **Compute GTAO (`GtaoPass`, Target):**
   - Half- or full-res compute horizon search followed by a 5×5 bilateral
     depth-aware denoise into `R8 AO`.
4. **Forward PBR (`ForwardPbrPass`):**
   - Active: Cook-Torrance GGX BRDF, split-sum IBL (verified embedded DFG LUT +
     PMREM cubemap from `Sky3D`), metallic-roughness maps (linear G = roughness,
     linear B = metallic), normal/occlusion/emissive maps, directional and point
     lights (up to 32), height fog, and anisotropic filtering.
   - Target: PCSS shadow filtering and GTAO sampling.
5. **Sky (`Sky3D`):**
   - Active: color or procedural Preetham/Hosek-style sky baked into PMREM mips
     (currently drawn first inside `hdrTarget` before opaque geometry in
     `Scene3D.cpp`). Re-bakes only when sun direction or sky parameters change,
     while intensity-only updates skip PMREM rebuilds.
   - Target: HDRI cubemap sky mode and post-opaque skybox pass ordering (with
     Reverse-Z depth test to avoid shading occluded sky pixels).
6. **Decals (`Decals3D`):**
   - Active: CPU projection cache clipped against receiver meshes within
     explicit budgets (`4096` nodes, `200,000` receiver triangles, `196,608`
     output vertices), drawn with depth writes disabled and polygon offset
     `(-2, -2)`.
7. **Transparents & Particles (`Effects3D`):**
   - Active: back-to-front sorted transparent surfaces with depth fade,
     interleaved with billboard, stretched, and mesh particle batches against
     transparent depth boundaries.
8. **NaN-Safe Bloom (`PostFX3D`, Open Fix `#8091`):**
   - Active: bright-pass extraction plus 5-level separable Gaussian blur
     (`shaders/postfx.frag`), enforcing the 512 MiB post-processing texture
     budget. Currently `postfx.frag` has no NaN/Inf sanitization (only
     `pbr_fragment.glsl` clamps its own shader outputs).
   - Priority fix (`#8091`): sanitize every HDR sample once at the bright-pass
     read in `postfx.frag` using IEEE-754 float bit tests
     (`(floatBitsToUint(c) & 0x7f800000u) == 0x7f800000u`) rather than
     `isnan`/`isinf` (which fast-math shader compilers, including Metal by
     default, can optimize away), replacing non-finite channels with `0.0` and
     clamping to FP16-safe luminance (`<= 65504.0`). A single corrupt texel
     must never blow out the bloom pyramid.
   - Target (`#8094`): upgrade the blur chain to a 13-tap downsample / tent
     upsample pyramid.
9. **Tonemap & Antialiasing (`PostFX3D`):**
   - Active: exposure scaling, AgX tone mapping, sRGB encoding, vignette, and
     SMAA (using embedded verified lookup tables documented in
     [SMAA.md](../assets/SMAA.md)).
   - Target: additional ACES and Neutral tone-mapping modes and FXAA option.
10. **Screen HUD & Editor Overlays (`Hud3D`):**
    - Active: safe-area game HUD (`panel`, `text`, `bar` nodes rasterized with
      admitted fonts).
    - Target: editor grid, transform gizmos, and entity-ID selection outlines
      composited before the HUD in editor mode.

## 3. Skeletal Animation Architecture (Target State, `#8093`)

Currently `Scene3D.cpp` evaluates glTF animations on the Qt render thread via
CPU vertex skinning, inverting a 4×4 matrix per joint per vertex every frame and
re-uploading dynamic vertex buffers. This does not scale past a few dozen
characters and prevents scripts from reading animated joint transforms.

### End-to-End Target Design

Pose evaluation is a pure deterministic function of `(asset, clip, time)` (and
cross-fade parameters when clip blending lands). Keeping evaluation pure lets
`NativeFrame` continue transmitting only compact `(animation, animationTime,
animationLoop)` values with no Zod wire-schema break and zero joint matrices in
snapshots or rollback clones:

```mermaid
flowchart LR
    Import["PreparedAssets\nglTF skins, inverseBind, clips,\n2nd vertex stream (JOINTS_0, WEIGHTS_0)"] --> EvalRender["Render-Thread Pose Eval (WorkerPool)\nfrom NativeFrame (asset, clip, time)\nclip cross-fades, nlerp, key cursors,\noffscreen culling, 3x4 affine joints"]
    Import --> EvalSim["Lazy Sim Pose Eval (on script joint query only)\nreuses identical pure AnimationSystem evaluator"]
    EvalRender --> Upload["Single Per-Frame Joint Palette Buffer\n(SSBO / Uniform Buffer Slice)\npaletteOffset in per-draw UBO/push"]
    Upload --> GPU["VSMainSkinned\nPrepass, ShadowPass, ForwardPbrPass\nbind pose == static mesh"]
```

### Concrete Implementation Rules

1. **Shared pure `AnimationSystem` evaluator (in `game_presentation`, headless):**
   - Evaluates joint palettes deterministically from `(asset, clip, time)`
     supporting clip cross-fades, `STEP`/`LINEAR`/`CUBICSPLINE` interpolation,
     normalized lerp (`nlerp`) for rotations, and per-track keyframe cursor
     caching (O(1) steady playback without scanning from key 0).
   - Allocates zero heap memory per frame (reuses flat joint-palette arrays).
   - Dispatches batches of 16 visible animators onto `WorkerPool`.
   - **Render path:** The render thread evaluates visible skeletons from
     `NativeFrame3D`'s `(animation, animationTime, animationLoop)` and uploads
     one joint palette buffer per frame. Offscreen skeletons are culled before
     pose evaluation.
   - **Simulation path:** Simulation advances only clip clocks on normal ticks
     and evaluates a skeleton's pose lazily in Phase 5 (before `onLateUpdate`)
     only when a script queries a joint or socket transform.
2. **GPU Skinning (`VSMainSkinned`):**
   - Static mesh vertex buffers stay immutable on the GPU, eliminating per-frame
     CPU vertex skinning and per-vertex matrix inversions.
   - Upload all visible skeletons' `3×4` affine joint matrices into one
     per-frame GPU buffer, with each skinned draw supplying its `paletteOffset`.
   - Compute skinned normals directly via the upper-left 3×3 (or cofactor
     matrix for non-uniform scale) in the vertex shader across prepass, shadow,
     and forward passes.
3. **Target budget:** 1,000 animated 24-joint characters evaluated in
   **< 0.5 ms** on `WorkerPool` (reference: Basalt achieves 0.13 ms on 8
   workers).

## 4. GPU Resource Cache and Lifetime Rules

1. **Retain hidden dynamic caches across frames (Target, open in `#8091`):**
   `Scene3D.cpp` currently clears `dynamicMeshes` and erases every unseen
   `dynamic:` mesh each frame (and rebuilds skinned meshes every frame). Target
   rule: never evict GPU vertex, index, or material caches solely because an
   entity was hidden or frustum-culled for a frame. Evict cached GPU resources
   only on entity despawn, scene change, document reload, or an explicit
   LRU/memory cap.
2. **Strict resource ceilings:** Every GPU cache (`Scene3D` meshes/textures,
   `Decals3D` projection buffers, `PostFX3D` transient targets, `Effects3D`
   particle vertex buffers) enforces deterministic byte and count limits and
   reports them via `RenderReport`.
3. **Render-thread-only destruction:** All `QRhiBuffer`, `QRhiTexture`,
   `QRhiSampler`, `QRhiGraphicsPipeline`, and `QRhiRenderTarget` instances are
   owned by `std::unique_ptr` inside each pass's `State` and destroyed only on
   the Qt render thread.

## 5. 2D Rendering Pipeline (`Scene2D`)

- Consumes typed `schema::NativeGame2dDocument`, `schema::NativeFrame2D`, and
  `RenderImages` (prepared via `prepareImagesTyped`).
- Resolves authored order (`frame.authoredOrder`), local-to-world parent
  transforms when `worldTransforms` is omitted (such as edit-mode previews),
  aspect-fitted camera projection, parallax backgrounds, sprite atlas UVs with
  pivot and trim rects, tilemap batches, ambient + up to 32 2D point lights,
  and screen HUD overlay.
- Emits typed `RenderReport` metrics (`drawCalls` and `entitiesRendered` as
  typed fields, plus `vertices`, `pointLights`, and `preparedImages` in
  `report.extras`).
