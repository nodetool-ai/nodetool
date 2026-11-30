# Native Game Rendering and Animation Design

This document defines the target 3D rendering pipeline, skeletal animation
architecture, GPU cache policy, and 2D renderer design for `native/game/src/render/`.

Related docs:

- [Native Game Engine Architecture](ARCHITECTURE.md)
- [Quality, Testing, and Verification](QUALITY_AND_TESTING.md)
- [Native Game Contributor Rules](../AGENTS.md)

## 1. Multi-Backend QRhi Architecture

- All desktop rendering runs through Qt 6.12 `QRhi` (Metal on macOS, Vulkan and
  OpenGL on Linux/Windows) hosted inside `GameViewport` (`QQuickRhiItem`).
- Simulation never touches GPU objects. Simulation publishes an immutable
  `std::shared_ptr<const schema::NativeFrame>` to `FrameMailbox`; the render
  thread reads `latestTyped()` in `GameViewportRenderer::synchronize()` and
  submits commands in `render()`.
- All files under `native/game/src/render/` are JSON-free. Render passes accept
  typed `schema::NativeGameDocument`, `schema::NativeFrame3D` / `NativeFrame2D`,
  and `schema::NativeGameEnvironment3D` structs and return typed `RenderReport`
  / `SkyReport3D` / `PostFXReport3D` / `HudLayout3D` values.
- Shaders compile offline via Qt `qsb` (`qt_add_shaders`) into SPIR-V, MSL,
  HLSL, and GLSL 300 es / 330 variants packaged into Qt resources. No runtime
  shader compilation occurs on user machines.

## 2. Target 3D Render Pipeline (One File Per Pass)

`Scene3D.cpp` currently orchestrates shadows, PBR opaque, transparent, decals,
particles, sky, post-processing, and HUD inside one ~1,950-line file. The target
design decomposes `Scene3D` into explicit pass modules — **one file per pass**
with declared input textures, output targets, and uniform layouts — matching the
render graph below.

```mermaid
flowchart LR
    P01["01. ShadowPass\n4 CSM @ 2048 + spot maps"] --> P02["02. Prepass\nReverse-Z D32, Normals, EntityID"]
    P02 --> P03["03. GtaoPass\nCompute horizon + 5x5 denoise"]
    P03 --> P04["04. ForwardPbrPass\nGGX + IBL + PCSS + height fog"]
    P04 --> P05["05. SkyboxPass\nProcedural or HDRI cubemap"]
    P05 --> P06["06. DecalPass\nProjected world-space batches"]
    P06 --> P07["07. TransparentPass\nBack-to-front + depth fade + particles"]
    P07 --> P08["08. BloomPass\nNaN-safe 13-tap down / tent up"]
    P08 --> P09["09. TonemapPass\nAgX / ACES / Neutral -> sRGB"]
    P09 --> P10["10. AntialiasPass\nSMAA or FXAA"]
    P10 --> P11["11. OverlayAndHudPass\nEditor grid/outline + Screen HUD"]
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
   - Texel-snapped directional cascades (2–4 splits, up to 2048²) plus bounded
     local shadow casters and PCSS soft penumbra.
   - Skinned meshes use the same GPU joint-palette shader path (`VSMainSkinned`)
     as the main pass.
2. **Depth / Normal / Entity-ID Prepass (`Prepass` — Target):**
   - Renders opaque static and skinned geometry first to eliminate overdraw in
     the PBR pass, populate Reverse-Z depth and view-space normals for GTAO, and
     write `R32_UINT` entity indices for zero-raycast editor picking and
     selection outlines.
3. **Compute GTAO (`GtaoPass` — Target):**
   - Half- or full-res compute horizon search followed by a 5×5 bilateral
     depth-aware denoise into `R8 AO`.
4. **Forward PBR (`ForwardPbrPass`):**
   - Cook-Torrance GGX BRDF, split-sum IBL (verified embedded DFG LUT + PMREM
     cubemap from `Sky3D`), metallic-roughness maps (linear G = roughness,
     linear B = metallic), normal/occlusion/emissive maps, directional + point
     lights, height fog, and anisotropic filtering.
5. **Sky (`Sky3D`):**
   - Procedural Preetham/Hosek-style sky or HDRI cubemap baked into PMREM mips.
   - Re-bakes only when sun direction or sky parameters change; intensity-only
     updates skip PMREM rebuilds.
6. **Decals (`Decals3D`):**
   - CPU projection cache clipped against receiver meshes within explicit
     budgets (`4096` nodes, `200,000` receiver triangles, `196,608` output
     vertices), drawn with depth writes disabled and polygon offset `(-2, -2)`.
7. **Transparents & Particles (`Effects3D`):**
   - Back-to-front sorted transparent surfaces with depth fade, interleaved with
     billboard, stretched, and mesh particle batches against transparent depth
     boundaries.
8. **NaN-Safe Bloom (`PostFX3D` — Priority Fix):**
   - Before entering the 13-tap downsample / tent upsample bloom chain, sanitize
     every HDR sample: replace `isnan`/`isinf` with `vec3(0.0)` and clamp to
     FP16 safe luminance (`<= 65504.0`). A single corrupt texel must never blow
     out the bloom pyramid.
   - Enforce the 512 MiB post-processing render-target memory budget.
9. **Tonemap & Antialiasing (`PostFX3D`):**
   - Exposure scaling, AgX (and ACES/Neutral), sRGB encoding, vignette, and
     SMAA (using embedded verified lookup tables documented in
     [SMAA.md](../assets/SMAA.md)).
10. **Editor Overlays & Screen HUD (`Hud3D`):**
    - Editor mode draws grid, gizmos, and entity-ID selection outlines before
      compositing the safe-area HUD (`panel`, `text`, `bar` nodes rasterized
      with admitted fonts).

## 3. Skeletal Animation Architecture (Target State)

Currently `Scene3D.cpp` evaluates glTF animations on the Qt render thread via
CPU vertex skinning, inverting a 4×4 matrix per joint per vertex every frame and
re-uploading dynamic vertex buffers. This does not scale past a few dozen
characters and prevents scripts from reading animated joint transforms.

### End-to-End Target Design

```mermaid
flowchart LR
    Import["PreparedAssets\nglTF skins, inverseBind, clips,\n2nd vertex stream (JOINTS_0, WEIGHTS_0)"] --> Eval["CPU AnimationSystem\n(pre-onLateUpdate, WorkerPool)\nclip cross-fades, nlerp, key cursors,\noffscreen culling, 3x4 affine joints"]
    Eval --> Upload["Single Per-Frame Joint Palette Buffer\n(SSBO / Uniform Buffer Slice)\npaletteOffset in per-draw UBO/push"]
    Upload --> GPU["VSMainSkinned\nPrepass, ShadowPass, ForwardPbrPass\nbind pose == static mesh"]
```

### Concrete Implementation Rules

1. **CPU `AnimationSystem` (in `game_presentation`, headless):**
   - Runs in Phase 5 of the simulation tick (after physics, before
     `onLateUpdate`) so scripts and attachments read current-frame joint poses.
   - Supports clip cross-fades, `STEP`/`LINEAR`/`CUBICSPLINE` interpolation,
     normalized lerp (`nlerp`) for rotations, and per-track keyframe cursor
     caching (O(1) steady playback without scanning from key 0).
   - Allocates zero heap memory per frame (reuses flat joint-palette arrays).
   - Dispatches batches of 16 animators onto `WorkerPool`.
   - Offscreen animators advance only their playback clock unless
     `updateWhenOffscreen` is set; headless servers evaluate poses lazily only
     when a script queries a joint.
2. **GPU Skinning (`VSMainSkinned`):**
   - Static mesh vertex buffers stay immutable on the GPU — zero per-frame CPU
     vertex skinning and zero per-vertex matrix inversions.
   - Upload all visible skeletons' `3×4` affine joint matrices into one
     per-frame GPU buffer; each skinned draw supplies its `paletteOffset`.
   - Compute skinned normals directly via the upper-left 3×3 (or cofactor
     matrix for non-uniform scale) in the vertex shader across prepass, shadow,
     and forward passes.
3. **Target budget:** 1,000 animated 24-joint characters evaluated in
   **< 0.5 ms** on `WorkerPool` (reference: Basalt achieves 0.13 ms on 8
   workers).

## 4. GPU Resource Cache and Lifetime Rules

1. **Retain hidden dynamic caches across frames:** Never evict GPU vertex,
   index, or material caches solely because an entity was hidden or frustum-culled
   for a frame. Evict cached GPU resources only on entity despawn, scene
   change, document reload, or an explicit LRU/memory cap.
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
- Emits typed `RenderReport` metrics (`drawCalls`, `entitiesRendered`,
  `vertices`, `pointLights`, `preparedImages`).
