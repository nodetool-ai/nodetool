/* ==========================================================================
   NodeTool × wrong.systems Integration Spec — Interactive Engine
   Pure vanilla JS, zero external runtime dependencies, file:// safe.
   ========================================================================== */

(function () {
  "use strict";

  const REDUCED_MOTION = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ------------------------------------------------------------------------
     1. Grounded Architectural Data
     ------------------------------------------------------------------------ */

  const PROFILES = {
    desktop: {
      label: "Desktop Studio",
      badge: "Desktop: Native + WASM + Stdio MCP",
      summary:
        "Desktop Studio runs native Rust binaries with optional Metal 3 GPU acceleration, local stdio MCP servers, and Blender 5.2+ fallback.",
      modes: {
        clipen: { text: "Native + WASM", tone: "ok" },
        sculta: { text: "External CLI / MCP", tone: "warn" },
        hullyeah: { text: "WASM + Metal Native", tone: "ok" },
        bonedry: { text: "Native + WASM", tone: "ok" },
        jolteon: { text: "Metal 3 / CPU (Source)", tone: "ok" },
        rootcause: { text: "Defer (Source)", tone: "muted" },
        planner: { text: "Optional Stdio MCP", tone: "muted" }
      }
    },
    cloud: {
      label: "Cloud Alpha",
      badge: "Cloud: WASM Workers + Remote HTTPS MCP",
      summary:
        "Cloud Alpha disables local stdio MCP and Blender. Permissive WASM modules run inside disposable worker_threads with strict CPU and triangle caps, while Sculta stays isolated or on remote HTTPS MCP.",
      modes: {
        clipen: { text: "WASM Worker", tone: "ok" },
        sculta: { text: "Remote MCP / Worker", tone: "warn" },
        hullyeah: { text: "WASM Worker", tone: "ok" },
        bonedry: { text: "WASM Worker", tone: "ok" },
        jolteon: { text: "CPU WASM / Worker", tone: "ok" },
        rootcause: { text: "WASM Worker (Later)", tone: "muted" },
        planner: { text: "Blocked (Stdio)", tone: "muted" }
      }
    },
    selfhosted: {
      label: "Self-Hosted Docker",
      badge: "Docker: Optional-Node WASM + Native CLIs",
      summary:
        "Self-hosted Docker ships optional-node WASM modules inside /app/backend/optional-node and allows admin-enabled native Linux binaries with runHostBinary concurrency semaphores.",
      modes: {
        clipen: { text: "Linux musl / WASM", tone: "ok" },
        sculta: { text: "Linux musl CLI", tone: "warn" },
        hullyeah: { text: "Linux Native / WASM", tone: "ok" },
        bonedry: { text: "Linux Native / WASM", tone: "ok" },
        jolteon: { text: "CPU / Vulkan (Source)", tone: "ok" },
        rootcause: { text: "Linux Native (Later)", tone: "muted" },
        planner: { text: "Admin Stdio MCP", tone: "muted" }
      }
    },
    browser: {
      label: "Browser Runner",
      badge: "Browser: Client WebAssembly Only",
      summary:
        "The browser workflow runner executes permissive WASM modules directly in Web Workers alongside Three.js OffscreenCanvas and Rapier3D, with zero server round-trips.",
      modes: {
        clipen: { text: "705 KB Web Worker", tone: "ok" },
        sculta: { text: "Remote MCP Only", tone: "warn" },
        hullyeah: { text: "903 KB Web Worker", tone: "ok" },
        bonedry: { text: "2.14 MB Web Worker", tone: "ok" },
        jolteon: { text: "479 KB Web Worker", tone: "ok" },
        rootcause: { text: "1.85 MB (Later)", tone: "muted" },
        planner: { text: "Unavailable", tone: "muted" }
      }
    }
  };

  const ENGINES = [
    {
      id: "hullyeah",
      rank: "Priority 01",
      name: "Hullyeah",
      version: "v0.4.0",
      stage: "Condition",
      license: "MIT OR Apache-2.0",
      licenseClass: "pill-mit",
      nativeSize: "1.0 MB",
      wasmSize: "903 KB",
      packaging: "npm hullyeah-3d + GitHub Releases (incl. Metal arm64)",
      replaces: "PyMeshLab + xatlas + CoACD + Blender PrepareForEngine",
      tagline: "Watertight mesh repair, quad retopology, UV packing, ray-traced AO/ORM baking, and multi-hull UCX_* collision shapes.",
      readoutMeta: "GLB -> Repair + UV/ORM + UCX_* Hulls -> Game & Model3D",
      targets: ["game", "model3d", "workflow"],
      codeLabel: "Hullyeah-Pipe",
      code: `load("raw_scan.glb")
  | weld() | repair() | align_z0()
  | pack_uvs() | bake_maps(res=1024, ao="raytrace")
  | decompose(per_part=true) | physics()
  | assert(watertight == true, self_intersections == 0)`,
      wiring: [
        "Upgrade <code>nodetool.model3d.RepairMesh</code> (<code>packages/video-nodes/src/nodes/model3d/cleanup.ts</code>) to preserve materials and close holes.",
        "Add <code>nodetool.model3d.ConditionMesh</code> as a cloud-safe counterpart to <code>nodetool.blender.PrepareForEngine</code>.",
        "Replace the 8-corner AABB stub in <code>createGameColliderCandidate3D</code> (<code>packages/game-renderer/src/renderer3d/import.ts</code>) with extracted <code>UCX_*</code> convex hulls for Rapier3D and Jolt."
      ],
      caveat:
        "Passed 100% of procedural tests, but real-world watertightness drops to 87.96% on CC0 meshes and 70.5% on Kenney/Quaternius assets. Its UV shelf packer trails xatlas (41.4-59.8% vs 61.7-71.5%). Disable --quantize and strip occlusionTexture for native/game targets."
    },
    {
      id: "clipen",
      rank: "Priority 02",
      name: "Clipen",
      version: "v0.6.0",
      stage: "2D Vector CAD",
      license: "MIT OR Apache-2.0",
      licenseClass: "pill-mit",
      nativeSize: "750 KB",
      wasmSize: "705 KB",
      packaging: "GitHub Releases + clipen_wasm.wasm + Homebrew tap",
      replaces: "Raw LLM SVG + paid raster vectorizers",
      tagline: "Exact 2D NURBS, G2/G3 fillets, involute gears, 10-mode Pathfinder, native .ai/.svg repair, and zero-dep PNG-to-Bezier tracing.",
      readoutMeta: "Clipen-Pipe / PNG -> Clean SVG + .forma -> Sketch & Sculta",
      targets: ["sketch", "workflow"],
      codeLabel: "Clipen-Pipe",
      code: `artboard(w=200, h=150, units="mm", bg="#0b101d");
plate = rect(148, 96, at=(26, 28))
      | fillet(all, 22, shape="g2")
      | diff(circle(26), at=(78, 76))
      | fill("#1f2e4a") | stroke("#76e891", width=1.2);`,
      wiring: [
        "Add headless <code>add_vector_layer</code> and <code>set_vector_layer</code> ops to <code>edit_sketch</code> (<code>packages/agents/src/capabilities/sketches.ts</code>) emitting presentation-attribute SVGs.",
        "Add an offline <code>clipen</code> provider to <code>nodetool.image.Vectorize</code> alongside remote <code>fal-ai/recraft/vectorize</code>.",
        "Export 2D profiles directly as <code>.forma</code> scripts into Sculta for 2D-to-3D CAD pipelines."
      ],
      caveat:
        "PNG tracer reads 8-bit non-interlaced PNGs only (pre-normalize inputs with sharp in NodeTool). Font reader supports TrueType outlines only. Not yet published to npm, so package via GitHub Releases SHA256SUMS and clipen_wasm.wasm."
    },
    {
      id: "sculta",
      rank: "Priority 03",
      name: "Sculta",
      version: "v0.4.7",
      stage: "3D CAD",
      license: "GPL-3.0-or-later",
      licenseClass: "pill-gpl",
      nativeSize: "2.3 MB",
      wasmSize: "1.4 MB (531 KB gz)",
      packaging: "npm sculta-3d + GitHub Releases (Linux/macOS/Win)",
      replaces: "Headless Blender bpy solid modeling",
      tagline: "Watertight CSG booleans, analytic B-rep STEP AP214 lifting, semantic edge selection, bevels, lofts, threads, and zero-GPU 4-view renders.",
      readoutMeta: "Sculta-Pipe / .forma -> Watertight GLB + STEP -> Model3D",
      targets: ["model3d", "game", "workflow"],
      codeLabel: "Sculta-Pipe",
      code: `flange = box(4, 2, 0.4)
  | mat("brushed_steel", color=(0.55, 0.68, 0.85), metallic=0.9, roughness=0.25)
  | bevel("top_rim", 0.06, segs=4)
  | cut(cyl(0.5, 1))
  | cut(cyl(0.22, 1), at=[(-1.4,-0.5,0), (-1.4,0.5,0), (1.4,-0.5,0), (1.4,0.5,0)])`,
      wiring: [
        "Register <code>sculta</code> in <code>packages/runtime-install</code> downloading SHA-256-verified GitHub Release binaries (same pattern as Blender and sd-cpp).",
        "Add <code>nodetool.model3d.CadFromScript</code> and a <code>generate_cad_model</code> agent capability producing watertight GLBs that enter <code>edit_model3d</code> via <code>add_model</code>.",
        "Keep strictly outside MIT workspace npm packages to preserve MIT/GPL separation."
      ],
      caveat:
        "GPL-3.0-or-later: never bundle sculta.wasm directly inside MIT-licensed @nodetool-ai/* packages. Also note Sculta .glb import preserves geometry only and exports solid PBR material factors without texture maps."
    },
    {
      id: "bonedry",
      rank: "Priority 04",
      name: "BoneDry",
      version: "v0.2.0",
      stage: "Rig & Animate",
      license: "MIT OR Apache-2.0",
      licenseClass: "pill-mit",
      nativeSize: "1.03 MB",
      wasmSize: "2.14 MB (728 KB gz)",
      packaging: "GitHub Releases + bonedry.wasm (not on npm)",
      replaces: "Blender Rigify + Maya rigging + manual keyframes",
      tagline: "Headless 3D and 2D rigging, closed-loop XPBD kinematics, FABRIK IK, cloth/hair, .bvh mocap cleanup, and swept-CCD animation verification.",
      readoutMeta: "GLB + BoneDry-Pipe -> Skinned Animated GLB -> Games & Blockout",
      targets: ["game", "model3d", "timeline", "workflow"],
      codeLabel: "BoneDry-Pipe",
      code: `load("gearbox.glb")
  | rig_from_parts(root="housing")
  | joint("drive", type="hinge", axis=(0, 1, 0), motor=2.0)
  | gear_couple("drive", "driven", ratio=2.0)
  | animate(duration=2.0, fps=30)
  | lint(strict=true, swept_ccd=true)`,
      wiring: [
        "Add <code>nodetool.model3d.RigAndAnimate</code> producing rigged, keyframed GLBs consumable by Three.js <code>cloneSkeleton</code> (web game) and <code>native/game</code> GPU skinning.",
        "Expand <code>blockout-3d</code> characters beyond 5 static poses and manual Euler bone rotations with IK and cleaned .bvh motion clips."
      ],
      caveat:
        "For native/game targets, enforce <= 128 GPU joints, STEP/LINEAR animation interpolation, and strip morph targets before install. Under Node WASM, BoneDry takes ~58.8 ms / 56.8 MB vs 20.8 ms / 3.4 MB native."
    },
    {
      id: "jolteon",
      rank: "Priority 05",
      name: "Jolteon",
      version: "v0.1.0",
      stage: "Render",
      license: "MIT",
      licenseClass: "pill-mit",
      nativeSize: "1.0 MB",
      wasmSize: "479 KB",
      packaging: "Source-only on GitHub (no Releases yet. npm jolteon is unrelated)",
      replaces: "Headless Blender EEVEE/Cycles & headless Chrome SwiftShader",
      tagline: "OpenPBR path tracer and fast renderer on CPU, Metal 3, and Vulkan 1.2 with AgX tonemapping, OpenEXR + Cryptomatte, and a 9-invariant --strict render oracle.",
      readoutMeta: "GLB / .blend -> AgX PNG + --strict Verdict -> Cloud & Timeline",
      targets: ["model3d", "timeline", "workflow"],
      codeLabel: "Jolteon-Pipe",
      code: `import("flange.glb")
camera(lens=60, fstop=1.4, focus=4)
  | frame(fill=0.62, az=32, el=25)
env("studio_3point")
render(engine="pt", spp=32, res=(1024, 1024), tone="agx")`,
      wiring: [
        "Unlock <code>render_model3d</code> on Cloud Alpha by routing to Jolteon when <code>isBlenderEnabled()</code> is false (<code>packages/agents/src/blender-gate.ts</code>).",
        "Provide a Chrome-free backend for <code>nodetool.model3d.RenderToImage</code> and timeline <code>preview_timeline_frame</code> / <code>render_model3d_reference</code> passes."
      ],
      caveat:
        "v0.1.0 has no prebuilt GitHub Release binaries yet (requires a CI Rust build from a pinned commit). Vulkan ignores programmable surface shaders, Mix/Add Blender shaders collapse into one PBR layer, and camera lens math must be tested against NodeTool's vertical-FOV contract."
    },
    {
      id: "rootcause",
      rank: "Priority 06",
      name: "Rootcause",
      version: "v0.1.0",
      stage: "Worlds",
      license: "MIT OR Apache-2.0",
      licenseClass: "pill-mit",
      nativeSize: "2.23 MB",
      wasmSize: "1.85 MB",
      packaging: "Source-only on GitHub (no Releases yet, not on npm)",
      replaces: "SpeedTree + Gaea + World Machine",
      tagline: "15 botanical species, 14 WWF biomes, stream-power terrain erosion, hydrological rivers/lakes, watertight cliffs, and architectural pad grading.",
      readoutMeta: "Rootcause-Pipe -> Terrain + Flora GLB -> 3D Games & Scenes",
      targets: ["game", "model3d", "workflow"],
      codeLabel: "Rootcause-Pipe",
      code: `units("m"); seed(42);
alpine = uplift_ridge(size=80, peak_m=260)
       | erode_analytical(time_myr=0.9)
       | stamp_pad(x=12, y=-8, width_m=20, length_m=14)
pine = tree("scots_pine", height=13.5) | auto_rig()`,
      wiring: [
        "Add <code>nodetool.model3d.GenerateWorld</code> to build deterministic terrain and flora GLBs for 3D games and blockout exteriors.",
        "Pair <code>stamp_pad()</code> with Sculta buildings so structures snap cleanly to graded terrain datums."
      ],
      caveat:
        "Early v0.1.0 without prebuilt releases or timed baselines. Eight of 15 botanical species still use illustrative shared growth coefficients. Defer core integration until upstream ships versioned binaries and calibrations."
    },
    {
      id: "planner",
      rank: "Optional MCP",
      name: "Goal Planner",
      version: "v0.2.2",
      stage: "Orchestration",
      license: "Python stdio gateway",
      licenseClass: "pill-py",
      nativeSize: "Python script",
      wasmSize: "N/A",
      packaging: "wrong-nebula/planner (gateway.py, v0.2.1 tag)",
      replaces: "N/A inside NodeTool (overlaps with NodeTool workflows + CodeAct)",
      tagline: "Single pooled stdio MCP tool (achieve) chaining all six engines backward with SHA-256 early-cutoff caching.",
      readoutMeta: "Optional local stdio MCP server only. Adopt patterns in TypeScript.",
      targets: ["workflow"],
      codeLabel: "Goal Planner JSON (External MCP)",
      code: `{
  "goals": ["poster"],
  "products": {
    "shape": { "engine": "sculta", "code": "box(1,2,0.5) | bevel(all,0.08)", "output": "shape.glb" },
    "poster": { "engine": "jolteon", "code": "import(\\"\${shape}\\")\\nrender(engine=\\"fast\\")", "output": "poster.png" }
  }
}`,
      wiring: [
        "Expose only as an optional local stdio MCP preset for Desktop power users via <code>EXTERNAL_MCP_SERVERS</code>.",
        "Do not embed Python <code>gateway.py</code> in NodeTool core: NodeTool already owns workflow DAGs, CodeAct, workspace storage, and generation caching. Port its compact 330-token Pipe cards and SHA-256 receipt pattern directly into TypeScript."
      ],
      caveat:
        "Even wrong.systems' essay notes chained multi-engine runs have the least published benchmark evidence so far, and running a Python stdio pool inside multi-tenant NodeTool Cloud violates security boundaries."
    }
  ];

  const BENCHMARKS = {
    footprint: {
      unit: "MB",
      footnote: "Install footprints from wrong.systems benchmarks and NodeTool AppBinaryRuntimePackage definitions.",
      rows: [
        { name: "Blender 5.2+ (NodeTool runtime)", value: 1100, display: "1,100 MB", kind: "old" },
        { name: "Chrome for Testing (headless WebGL)", value: 400, display: "400 MB", kind: "old" },
        { name: "All 6 wrong.systems native binaries combined", value: 8.4, display: "8.4 MB", kind: "new" },
        { name: "Sculta WASM (gzipped)", value: 0.53, display: "0.53 MB gz", kind: "wasm" },
        { name: "Hullyeah WASM", value: 0.90, display: "0.90 MB", kind: "wasm" },
        { name: "Jolteon WASM", value: 0.48, display: "0.48 MB", kind: "wasm" }
      ]
    },
    latency: {
      unit: "ms",
      footnote: "Cold-start measurements on Apple M1 arm64 (single-run cells on Jolteon; warm Blender sessions avoid startup cost).",
      rows: [
        { name: "Blender 5.3 EEVEE-Next (1024×1024 still)", value: 5308, display: "5,308 ms", kind: "old" },
        { name: "Blender 5.3 Cycles CPU + OIDN (512×512, 32 spp)", value: 5116, display: "5,116 ms", kind: "old" },
        { name: "Blender 5.3 bpy CAD eval (median)", value: 1307, display: "1,307 ms", kind: "old" },
        { name: "Jolteon Metal 3 path trace (512×512, 32 spp)", value: 725, display: "725 ms", kind: "new" },
        { name: "Jolteon CPU fast mode (1024×1024 still)", value: 348, display: "348 ms", kind: "new" },
        { name: "Sculta CAD eval + GLB (median)", value: 25.9, display: "25.9 ms", kind: "wasm" }
      ]
    },
    memory: {
      unit: "MB",
      footnote: "Peak RSS measurements. Note Blender CAD row is empty bpy startup while Sculta row is a v0.2 CAD evaluation.",
      rows: [
        { name: "Blender Cycles CPU + OIDN (512×512 PT)", value: 574, display: "574 MB", kind: "old" },
        { name: "Blender bpy rigging & animation", value: 235.9, display: "235.9 MB", kind: "old" },
        { name: "Python trimesh + xatlas mesh prep", value: 99.4, display: "99.4 MB", kind: "old" },
        { name: "Jolteon Metal 3 path trace", value: 52, display: "52 MB", kind: "new" },
        { name: "Hullyeah mesh conditioning", value: 4.58, display: "4.58 MB", kind: "wasm" },
        { name: "BoneDry rigging & kinematics", value: 3.4, display: "3.4 MB", kind: "wasm" }
      ]
    }
  };

  const AUTHOR_COMPARISONS = {
    "3d": {
      footnote: "Across 12 models in blind trials, Sculta-Pipe cut completion tokens 3.49× and lifted Pass@3 from 79.1% to 95.5%.",
      leftTitle: "Today: Headless bpy / Primitives",
      leftStat: "~1,307 ms cold start · index-addressed edges · no watertight check",
      leftCode: `import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_cylinder_add(vertices=64, radius=0.62, depth=0.42)
# Must guess edge indices for bevels, configure boolean solver,
# hope manifold holds, then export GLB blind...
bpy.ops.export_scene.gltf(filepath="dial.glb", export_format="GLB")`,
      rightTitle: "With Sculta-Pipe",
      rightStat: "25.9 ms median · semantic selectors · WT=OK NM=0 B=0",
      rightCode: `body = cyl(0.62, 0.42, segs=64)
  | bevel("top_rim", 0.07, segs=6)
  | cut(sphere(0.16), at=[(0.32, 0.0, 0.26)])
  | smooth(angle=42)
# Strict mode auto-rolls back if watertightness fails`
    },
    "2d": {
      footnote: "Clipen compiles 13.0× fewer tokens than exported SVG across 10 tasks and enforces SI=0 zero self-intersection lint.",
      leftTitle: "Today: Raw SVG / Browser-Only Sketch",
      leftStat: "Headless edit_sketch cannot create vector layers · brittle coordinates",
      leftCode: `<svg viewBox="0 0 200 150" xmlns="http://www.w3.org/2000/svg">
  <!-- Hundreds of brittle cubic Bezier commands for rounded CNC slots,
       involute gear teeth, and boolean cutouts that models miscalculate -->
  <path d="M 48 28 L 152 28 C 164.15 28 174 37.85 174 50 ..."/>
</svg>`,
      rightTitle: "With Clipen-Pipe -> Sketch Vector Layer",
      rightStat: "24.3 ms native/WASM · SHA-256 bit-identical · offline PNG trace",
      rightCode: `artboard(w=200, h=150, units="mm");
plate = rect(148, 96, at=(26, 28))
      | fillet(all, 22, shape="g2")
      | diff(circle(26), at=(78, 76));
gear(26, module=1.85, at=(78, 76)) | fill("#f5b342");`
    }
  };

  const GLTF_PROFILES = {
    native_game: [
      { feat: "KHR_mesh_quantization", status: "reject", badge: "Disable flag", action: "Pass --no-quantize to Hullyeah. PreparedAssets rejects quantized vertex extensions." },
      { feat: "occlusionTexture (ORM)", status: "transform", badge: "Bake / Strip", action: "native/game rejects occlusionTexture. Multiply AO into baseColorTexture or strip channel." },
      { feat: "UCX_* Convex Hulls", status: "transform", badge: "Extract JSON", action: "Split UCX_* nodes out of visual GLB into Jolt NativeGameCollider assets." },
      { feat: "Morph Targets", status: "reject", badge: "Strip", action: "Disable morph export in BoneDry. PreparedAssets explicitly rejects morph targets." },
      { feat: "Skeletal Skins", status: "pass", badge: "Pass (<=128)", action: "Supported via QRhi GPU skinning up to 128 joints (CPU fallback above 128)." },
      { feat: "TRS Animations", status: "transform", badge: "Resample", action: "Keep STEP or LINEAR samplers only. Resample any CUBICSPLINE tracks." }
    ],
    web_game: [
      { feat: "KHR_mesh_quantization", status: "transform", badge: "Check loader", action: "Keep standard uncompressed attributes so normalizeGameModel3D parses cleanly." },
      { feat: "occlusionTexture (ORM)", status: "pass", badge: "Supported", action: "Three.js MeshStandardMaterial renders embedded ORM occlusion/roughness/metallic maps." },
      { feat: "UCX_* Convex Hulls", status: "transform", badge: "Extract Rapier", action: "Parse UCX_* hulls in import.ts into Rapier3D convexHull collider bindings instead of 8-corner AABB." },
      { feat: "Morph Targets", status: "transform", badge: "Visual only", action: "Allowed on visuals, rejected on collider meshes (provide rigid UCX_* hulls separately)." },
      { feat: "Skeletal Skins", status: "pass", badge: "Supported", action: "Cloned cleanly via cloneSkeleton() in packages/game-renderer/src/renderer3d/assets/instances.ts." },
      { feat: "TRS Animations", status: "pass", badge: "Supported", action: "Three.js AnimationMixer plays glTF animation clips directly." }
    ],
    model3d: [
      { feat: "KHR_mesh_quantization", status: "reject", badge: "Disable flag", action: "packages/model3d/src/validate.ts rejects Draco, meshopt, KTX2, and undeclared required extensions." },
      { feat: "occlusionTexture (ORM)", status: "pass", badge: "Preserved", action: "Untouched materials and textures survive edit_model3d operations byte-for-byte." },
      { feat: "UCX_* Convex Hulls", status: "transform", badge: "Strip on import", action: "Omit UCX_* collision proxy meshes when importing display props via add_model." },
      { feat: "Morph Targets", status: "pass", badge: "Preserved", action: "Retained in glTF buffers by @nodetool-ai/model3d." },
      { feat: "Skeletal Skins", status: "pass", badge: "Preserved", action: "Intact unless a joint is deleted (delete_object strips orphaned skins safely)." },
      { feat: "Node IDs", status: "transform", badge: "Stamp extras", action: "Stamp stable node.extras.nodetool_id handles on import so edits never drift on index renumbering." }
    ]
  };

  const ARCH_LAYERS = {
    l1: {
      title: "Layer 01: External MCP (Works Today, Zero Code Changes)",
      desc: "NodeTool's existing External MCP pool already supports public Streamable HTTP endpoints on Cloud and stdio commands on Desktop and local admin installs.",
      files: [
        "packages/websocket/src/external-mcp.ts",
        "packages/agents/src/tools/external-mcp-tools.ts",
        "packages/integration-nodes/src/nodes/mcp-tool.ts"
      ],
      points: [
        "Register https://wrong.systems/mcp in Settings to get remote edge eval_sculta and eval_clipen on Cloud Alpha right now (passes safeFetch SSRF guard).",
        "On Desktop Studio, register local stdio servers (sculta-3d, hullyeah-3d, clipen, bonedry) and invoke them from chat agents (mcp_<server>_<tool>) or workflows via lib.mcp.CallMcpTool.",
        "Limitation: MCP returns text/links rather than native model_3d sockets or Sketch vector layers, and stdio servers stay blocked on multi-tenant cloud."
      ],
      snippetTitle: "Ready-to-paste Settings › External MCP config (Desktop)",
      snippet: `{
  "mcpServers": {
    "wrong-remote": { "url": "https://wrong.systems/mcp" },
    "hullyeah": { "command": "npx", "args": ["-y", "-p", "hullyeah-3d", "hullyeah-3d-mcp"] },
    "sculta": { "command": "npx", "args": ["-y", "-p", "sculta-3d", "sculta-mcp"] },
    "clipen": { "command": "clipen", "args": ["mcp"] }
  }
}`
    },
    l2: {
      title: "Layer 02: Dual Execution Substrate (WASM Workers + Managed Binaries)",
      desc: "Abstract each engine behind one small runner interface mirroring packages/blender-nodes/src/run-job.ts so nodes never branch on local vs. cloud storage.",
      files: [
        "packages/runtime-install/src/packages/definitions.ts",
        "packages/protocol/src/runtime-npm-packages.ts",
        "packages/runtime/src/host-binaries.ts",
        "scripts/bundle-backend.mjs"
      ],
      points: [
        "WASM tier (Cloud, Docker, Browser): run hullyeah-3d and clipen_wasm.wasm inside disposable worker_threads with strict per-call wall-clock timeouts and AbortSignal worker.terminate().",
        "Register any package loading sibling .wasm files in COMMON_EXTERNAL_PACKAGES inside scripts/bundle-backend.mjs so esbuild never breaks import.meta.url paths.",
        "Native binary tier (Desktop, CLI, Self-Hosted): add SHA-256-verified GitHub Release installers in runtime-install (following SdCppRuntimePackage) staged through context.workspace.scratchDir() with scrubbed env and declared output allowlists."
      ],
      snippetTitle: "Why QuickJS wasm-sandbox is NOT used here",
      snippet: `// packages/agents/docs/js-sandbox.md § Host WASM modules:
// src/wasm-sandbox/ is SCALAR-ONLY (i32 / f32 / f64, max 8 args).
//
// Correct seam for CodeAct & Code nodes:
// packages/agents/src/host-modules/ -> returns sandbox://media/<id> handles
const conditioned = await hullyeah.condition(modelHandle, {
  target: "game_web",
  decompose: true,
  strict: true
});`
    },
    l3: {
      title: "Layer 03: Workflow Nodes, Agent Capabilities & System Skills",
      desc: "Upgrade weak existing nodes while adding a clean optional feature pack in feature-catalog.ts and concise single-file system skills.",
      files: [
        "packages/server-minimal/src/feature-catalog.ts",
        "packages/agents/src/capabilities/model3d.ts",
        "packages/agents/src/capabilities/sketches.ts",
        "packages/agents/src/blender-gate.ts",
        "packages/system-skills/"
      ],
      points: [
        "Upgrades: Hullyeah-backed RepairMesh, offline Clipen provider on Vectorize, and cloud-capable render_model3d routing to Jolteon when Blender is absent.",
        "New Pipe nodes: ConditionMesh (Hullyeah), DrawVector & TraceToVector (Clipen), CadFromScript (Sculta via external CLI), RigAndAnimate (BoneDry), PathTrace (Jolteon).",
        "Headless Sketch vectors: add add_vector_layer to edit_sketch so agents can author clean presentation-attribute SVGs without an open browser editor.",
        "Skills: ship compact single-file SKILL.md docs in packages/system-skills/ (non-featured to keep base prompt lean, loaded on demand from nodetool-3d-scene, nodetool-sketch, and native-game)."
      ],
      snippetTitle: "Cloud-capable render_model3d engine selection",
      snippet: `// packages/agents/src/capabilities/model3d.ts
type RenderEngine = "jolteon_fast" | "jolteon_pt" | "eevee" | "cycles";

// On Cloud Alpha (isBlenderEnabled() === false):
// - eevee / cycles stay gated off
// - jolteon_fast / jolteon_pt execute via worker + return 95-tok --strict oracle`
    },
    l4: {
      title: "Layer 04: Game Engine & Timeline Pipeline Bridges",
      desc: "Connect conditioned meshes, UCX_* physics hulls, skinned rigs, and fast renders directly into NodeTool's web/native game engines and timeline clips.",
      files: [
        "packages/game-renderer/src/renderer3d/import.ts",
        "packages/game-runtime/src/spatial3d/world.ts",
        "native/game/generated/NativeGameTypes.h",
        "packages/agents/src/capabilities/timeline-reference.ts"
      ],
      points: [
        "Fix createGameColliderCandidate3D (import.ts lines 259-263): parse Hullyeah UCX_* submeshes into true compound convex hulls for Rapier3D and validated Jolt collider assets.",
        "Target-profile sanitizer: enforce each consumer's glTF limits automatically (no quantization/morphs/occlusionTexture on native/game; <=128 GPU joints; STEP/LINEAR tracks).",
        "Timeline fallback: once Jolteon ships versioned releases, route preview_timeline_frame and render_model3d_reference (beauty/clay/depth/normal) through Jolteon on hosts without Chrome."
      ],
      snippetTitle: "Replacing the 8-corner AABB stub in import.ts",
      snippet: `// Before (packages/game-renderer/src/renderer3d/import.ts:259):
// for (const x of [min.x, max.x]) ... -> 8 bounding box corners only!
//
// After (with Hullyeah UCX_* decomposition):
// 1. Run Hullyeah: load(glb) | repair() | decompose(per_part=true)
// 2. Extract UCX_* hull vertex arrays -> Rapier compound ConvexPolyhedron
// 3. Strip UCX_* nodes from visual GLB before caching`
    }
  };

  const ROADMAP = [
    {
      id: "a1",
      code: "Phase A1",
      title: "MCP Presets & Evals",
      time: "1-2 days",
      summary: "Wire zero-code External MCP presets and measure real LLM pass rates and latency on NodeTool's own 3D and Sketch tasks before writing runtime wrappers.",
      deliverables: [
        "Add documented one-click MCP config presets for https://wrong.systems/mcp (Cloud + Local) and local sculta-3d / hullyeah-3d / clipen stdio servers.",
        "Run benchmark comparison against existing edit_model3d and SVG prompts using NodeTool's eval harness.",
        "Validate whether --strict spatial/visual oracle outputs reduce agent repair turns."
      ],
      files: [
        "packages/websocket/src/external-mcp.ts",
        "packages/system-skills/nodetool-3d-scene/SKILL.md"
      ],
      gates: [
        "Verify SSRF guard allows https://wrong.systems/mcp on cloud profile",
        "Verify stdio MCP remains blocked on multi-tenant cloud"
      ]
    },
    {
      id: "a2",
      code: "Phase A2",
      title: "Hullyeah WASM + Colliders",
      time: "1-2 weeks",
      summary: "Highest-ROI native integration. Permissive MIT/Apache-2.0 license, already published on npm (hullyeah-3d) with Node + browser WASM and macOS Metal native builds.",
      deliverables: [
        "Add hullyeah-3d to runtime-npm-packages.ts and COMMON_EXTERNAL_PACKAGES in scripts/bundle-backend.mjs behind a worker_threads timeout wrapper.",
        "Ship nodetool.model3d.ConditionMesh with game_web, game_native, and model3d target profiles.",
        "Upgrade createGameColliderCandidate3D in game-renderer/src/renderer3d/import.ts to build real convex hulls from Hullyeah UCX_* outputs."
      ],
      files: [
        "packages/protocol/src/runtime-npm-packages.ts",
        "packages/video-nodes/src/nodes/model3d/",
        "packages/game-renderer/src/renderer3d/import.ts",
        "scripts/bundle-backend.mjs"
      ],
      gates: [
        "node scripts/verify-backend-bundle.mjs passes with .wasm staged",
        "Vitest tests prove concave archway collider passes capsule walk test",
        "native/game PreparedAssets validation passes on game_native profile output"
      ]
    },
    {
      id: "a3",
      code: "Phase A3",
      title: "Clipen + Headless Sketch",
      time: "1-2 weeks",
      summary: "Unlock offline 2D vector CAD, local PNG-to-SVG tracing, and headless SVG vector layers in NodeTool Sketches with zero MIT license friction.",
      deliverables: [
        "Package clipen v0.6.0 (SHA-256-verified GitHub Release binaries + clipen_wasm.wasm worker).",
        "Add nodetool.vector.DrawVector and an offline clipen backend on nodetool.image.Vectorize (pre-normalizing PNGs to 8-bit non-interlaced via sharp).",
        "Add add_vector_layer and set_vector_layer ops to edit_sketch so agents can author clean vector layers headlessly."
      ],
      files: [
        "packages/runtime-install/src/packages/",
        "packages/image-nodes/src/nodes/image.ts",
        "packages/agents/src/capabilities/sketches.ts",
        "packages/system-skills/nodetool-sketch/SKILL.md"
      ],
      gates: [
        "render_sketch composites Clipen SVG vector layers identically on Node and browser",
        "npm run capabilities:check passes after edit_sketch schema update",
        "8-bit PNG normalization handles 16-bit/interlaced/WebP inputs cleanly"
      ]
    },
    {
      id: "a4",
      code: "Phase A4",
      title: "Sculta Runtime Binary",
      time: "1-2 weeks",
      summary: "Bring parametric B-rep CAD, semantic bevels, and STEP/3MF export to NodeTool while keeping GPL-3.0-or-later strictly outside MIT workspace packages.",
      deliverables: [
        "Add sculta to packages/runtime-install (AppBinaryRuntimePackage / GitHub Release SHA-256 verifier) so users install via nodetool runtime add sculta.",
        "Create an isolated runner over runHostBinary + workspace.scratchDir() with declared output allowlists.",
        "Expose nodetool.model3d.CadFromScript and generate_cad_model feeding watertight GLBs straight into edit_model3d (add_model)."
      ],
      files: [
        "packages/runtime-install/src/packages/definitions.ts",
        "packages/protocol/src/missing-runtime-package.ts",
        "packages/agents/src/capabilities/model3d.ts"
      ],
      gates: [
        "Zero GPL code bundled inside any MIT @nodetool-ai/* package",
        "Missing binary triggers standard MissingRuntimePackageError install prompt",
        "Strict-mode watertightness failures surface structured rollback diagnostics"
      ]
    },
    {
      id: "a5",
      code: "Phase A5",
      title: "BoneDry, Jolteon & Later Worlds",
      time: "Phase 2 pilot",
      summary: "Pilot BoneDry v0.2.0 WASM for game and blockout rigging, benchmark Jolteon from a pinned commit for cloud rendering, and defer Rootcause until versioned releases ship.",
      deliverables: [
        "Wire BoneDry v0.2.0 (bonedry.wasm) with a target-profile sanitizer (<=128 joints, no morphs for native/game) into RigAndAnimate.",
        "Build Jolteon from a pinned Rust commit in CI to benchmark render_model3d and timeline blockout clay/depth/normal passes against NodeTool's vertical-FOV camera tests.",
        "Revisit Rootcause once upstream publishes GitHub Releases and per-species growth calibrations."
      ],
      files: [
        "packages/agents/src/blender-gate.ts",
        "packages/agents/src/capabilities/timeline-reference.ts",
        "packages/video-nodes/src/nodes/model3d/render.ts"
      ],
      gates: [
        "Jolteon camera framing matches packages/blender-nodes/tests/camera-lens.test.ts",
        "Linux CPU/Vulkan parity measured before enabling cloud render_model3d",
        "BoneDry skinned GLBs pass native/game GPU skinning render tests"
      ]
    }
  ];

  /* ------------------------------------------------------------------------
     2. Shared State
     ------------------------------------------------------------------------ */

  const state = {
    profile: "desktop",
    heroStage: "hullyeah",
    selectedEngine: "hullyeah",
    diagTab: "colliders",
    colliderMode: "aabb",
    benchMode: "footprint",
    authorMode: "3d",
    gltfTarget: "native_game",
    archLayer: "l4",
    roadmapPhase: "a1"
  };

  /* ------------------------------------------------------------------------
     3. Helpers
     ------------------------------------------------------------------------ */

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function setupHiDpiCanvas(canvas, cssW, cssH) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return ctx;
  }

  /* ------------------------------------------------------------------------
     4. Profile Switcher & Hero Stage Sync
     ------------------------------------------------------------------------ */

  const profileButtons = document.querySelectorAll("#profile-controls .seg-btn");
  const profileSummaryEl = document.getElementById("profile-summary");
  const stageProfileBadgeEl = document.getElementById("stage-profile-badge");
  const heroStageButtons = document.querySelectorAll("#hero-stage-nodes .stage-node");
  const stageReadoutEl = document.getElementById("stage-readout");
  const targetChips = document.querySelectorAll("#stage-targets .target-chip");

  function renderProfile() {
    const p = PROFILES[state.profile];
    profileButtons.forEach((btn) => {
      const active = btn.dataset.profile === state.profile;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", String(active));
    });
    profileSummaryEl.textContent = p.summary;
    stageProfileBadgeEl.textContent = p.badge;

    document.querySelectorAll("[data-mode-for]").forEach((el) => {
      const engId = el.dataset.modeFor;
      const mode = p.modes[engId];
      if (!mode) return;
      el.textContent = mode.text;
      el.classList.remove("is-warn", "is-muted");
      if (mode.tone === "warn") el.classList.add("is-warn");
      if (mode.tone === "muted") el.classList.add("is-muted");
    });

    renderEngineDetail();
  }

  function selectHeroStage(stageId, syncWorkbench) {
    state.heroStage = stageId;
    const eng = ENGINES.find((e) => e.id === stageId) || ENGINES[0];

    heroStageButtons.forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.stage === stageId);
    });

    stageReadoutEl.innerHTML =
      `<span class="readout-name">${escapeHtml(eng.name)} (${escapeHtml(eng.stage)})</span>` +
      `<span class="readout-meta">${escapeHtml(eng.readoutMeta)}</span>`;

    targetChips.forEach((chip) => {
      chip.classList.toggle("is-lit", eng.targets.includes(chip.dataset.target));
    });

    if (syncWorkbench) {
      state.selectedEngine = stageId;
      renderEngineRail();
      renderEngineDetail();
    }

    drawHeroFrame(heroAnimTime);
  }

  profileButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      state.profile = btn.dataset.profile;
      renderProfile();
    });
  });

  heroStageButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      selectHeroStage(btn.dataset.stage, true);
    });
  });

  /* ------------------------------------------------------------------------
     5. Hero Orthographic Isometric Specimen Canvas (#hero-canvas)
     ------------------------------------------------------------------------ */

  const heroCanvas = document.getElementById("hero-canvas");
  let heroAnimTime = 0.65;

  function isoProject(x, y, z, angle, cx, cy, scale) {
    const ca = Math.cos(angle);
    const sa = Math.sin(angle);
    const rx = x * ca - z * sa;
    const rz = x * sa + z * ca;
    const px = cx + (rx - rz * 0.62) * scale;
    const py = cy + (rx * 0.28 + rz * 0.34 - y * 0.88) * scale;
    return [px, py];
  }

  function drawIsoBox(ctx, cx, cy, scale, angle, x0, y0, z0, x1, y1, z1, stroke, fillTop, fillSide) {
    const pts = [
      isoProject(x0, y0, z0, angle, cx, cy, scale),
      isoProject(x1, y0, z0, angle, cx, cy, scale),
      isoProject(x1, y0, z1, angle, cx, cy, scale),
      isoProject(x0, y0, z1, angle, cx, cy, scale),
      isoProject(x0, y1, z0, angle, cx, cy, scale),
      isoProject(x1, y1, z0, angle, cx, cy, scale),
      isoProject(x1, y1, z1, angle, cx, cy, scale),
      isoProject(x0, y1, z1, angle, cx, cy, scale)
    ];

    if (fillSide) {
      ctx.fillStyle = fillSide;
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      ctx.lineTo(pts[1][0], pts[1][1]);
      ctx.lineTo(pts[5][0], pts[5][1]);
      ctx.lineTo(pts[4][0], pts[4][1]);
      ctx.closePath();
      ctx.fill();

      ctx.beginPath();
      ctx.moveTo(pts[1][0], pts[1][1]);
      ctx.lineTo(pts[2][0], pts[2][1]);
      ctx.lineTo(pts[6][0], pts[6][1]);
      ctx.lineTo(pts[5][0], pts[5][1]);
      ctx.closePath();
      ctx.fill();
    }

    if (fillTop) {
      ctx.fillStyle = fillTop;
      ctx.beginPath();
      ctx.moveTo(pts[4][0], pts[4][1]);
      ctx.lineTo(pts[5][0], pts[5][1]);
      ctx.lineTo(pts[6][0], pts[6][1]);
      ctx.lineTo(pts[7][0], pts[7][1]);
      ctx.closePath();
      ctx.fill();
    }

    const edges = [
      [0, 1], [1, 2], [2, 3], [3, 0],
      [4, 5], [5, 6], [6, 7], [7, 4],
      [0, 4], [1, 5], [2, 6], [3, 7]
    ];
    ctx.strokeStyle = stroke;
    ctx.beginPath();
    edges.forEach(([a, b]) => {
      ctx.moveTo(pts[a][0], pts[a][1]);
      ctx.lineTo(pts[b][0], pts[b][1]);
    });
    ctx.stroke();
  }

  function drawHeroFrame(t) {
    const W = 580;
    const H = 310;
    const ctx = setupHiDpiCanvas(heroCanvas, W, H);

    // Drafting cobalt blueprint bed
    ctx.fillStyle = "#172038";
    ctx.fillRect(0, 0, W, H);

    // Minor precision grid
    ctx.strokeStyle = "rgba(130, 165, 230, 0.11)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 20; x < W; x += 20) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, H);
    }
    for (let y = 20; y < H; y += 20) {
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
    }
    ctx.stroke();

    // Frame registration marks
    ctx.strokeStyle = "rgba(180, 205, 245, 0.28)";
    ctx.strokeRect(12, 12, W - 24, H - 24);

    const stage = state.heroStage;
    const angle = 0.48 + Math.sin(t * 0.7) * 0.24;

    if (stage === "clipen") {
      // 2D CAD G2-filleted bracket + involute gear profile
      ctx.save();
      ctx.translate(185, 155);
      // Dimension lines
      ctx.strokeStyle = "rgba(165, 195, 245, 0.45)";
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(-110, -76);
      ctx.lineTo(110, -76);
      ctx.moveTo(-125, -55);
      ctx.lineTo(-125, 55);
      ctx.stroke();
      ctx.setLineDash([]);

      // G2-filleted outer plate
      ctx.fillStyle = "rgba(74, 185, 165, 0.14)";
      ctx.strokeStyle = "#7ce0cc";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(-105, -55, 210, 110, 22);
      ctx.fill();
      ctx.stroke();

      // Cutout circle
      ctx.fillStyle = "#172038";
      ctx.strokeStyle = "#f28544";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(-42, 0, 28, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Rotating involute gear
      ctx.save();
      ctx.translate(45, 0);
      ctx.rotate(t * 0.55);
      ctx.strokeStyle = "#f2b84b";
      ctx.fillStyle = "rgba(242, 184, 75, 0.18)";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      const teeth = 12;
      for (let i = 0; i < teeth * 4; i++) {
        const a = (i / (teeth * 4)) * Math.PI * 2;
        const r = i % 4 === 1 || i % 4 === 2 ? 32 : 24;
        const gx = Math.cos(a) * r;
        const gy = Math.sin(a) * r;
        if (i === 0) ctx.moveTo(gx, gy);
        else ctx.lineTo(gx, gy);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, 9, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      // Callout labels
      ctx.fillStyle = "#c9d9f5";
      ctx.font = '11px "JetBrains Mono", monospace';
      ctx.fillText("148.0 mm", -28, -83);
      ctx.fillText("R22 G2", 62, -62);
      ctx.restore();

      // Right side export pipeline box
      drawHudPanel(ctx, 344, 48, 212, 212, "CLIPEN-PIPE OUTPUTS", [
        "SVGOMG .svg -> Sketch",
        "2D .forma  -> Sculta",
        "PNG trace  -> 8-bit Bezier",
        "Parity     -> 11/11 SHA-256",
        "Footprint  -> 705 KB WASM"
      ], "#7ce0cc");
    } else if (stage === "sculta") {
      // Isometric machined flange with center bore + 4 bolt holes
      const cx = 184;
      const cy = 165;
      const sc = 40;
      ctx.lineWidth = 1.5;
      drawIsoBox(ctx, cx, cy, sc, angle, -2.0, -0.35, -1.2, 2.0, 0.35, 1.2, "#9bc1ff", "rgba(115, 165, 240, 0.22)", "rgba(55, 90, 150, 0.25)");
      drawIsoBox(ctx, cx, cy, sc, angle, -0.85, 0.35, -0.85, 0.85, 1.05, 0.85, "#f28544", "rgba(242, 133, 68, 0.22)", "rgba(242, 133, 68, 0.14)");

      // Center bore ellipse & 4 bolt circles on top plane
      const holes = [[0, 1.05, 0, 0.42], [-1.45, 0.35, -0.7, 0.2], [-1.45, 0.35, 0.7, 0.2], [1.45, 0.35, -0.7, 0.2], [1.45, 0.35, 0.7, 0.2]];
      holes.forEach(([hx, hy, hz, hr], idx) => {
        ctx.strokeStyle = idx === 0 ? "#f2b84b" : "#7ce0cc";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        for (let i = 0; i <= 24; i++) {
          const a = (i / 24) * Math.PI * 2;
          const p = isoProject(hx + Math.cos(a) * hr, hy, hz + Math.sin(a) * hr, angle, cx, cy, sc);
          if (i === 0) ctx.moveTo(p[0], p[1]);
          else ctx.lineTo(p[0], p[1]);
        }
        ctx.stroke();
      });

      drawHudPanel(ctx, 344, 48, 212, 212, "SCULTA ORACLE", [
        "Watertight -> WT=OK",
        "Non-manif  -> NM=0",
        "Boundary   -> B=0",
        "Exports    -> GLB / STEP",
        "License    -> GPL-3.0 (CLI)"
      ], "#f2b84b");
    } else if (stage === "hullyeah") {
      // Concave L-bracket mesh + decomposed UCX_00 / UCX_01 hulls
      const cx = 184;
      const cy = 165;
      const sc = 44;
      ctx.lineWidth = 1.4;
      // Base vertical hull UCX_00
      drawIsoBox(ctx, cx, cy, sc, angle, -1.5, -0.8, -0.8, -0.35, 1.25, 0.8, "#7ce0cc", "rgba(124, 224, 204, 0.20)", "rgba(124, 224, 204, 0.10)");
      // Horizontal arm hull UCX_01
      drawIsoBox(ctx, cx, cy, sc, angle, -0.35, -0.8, -0.8, 1.55, 0.05, 0.8, "#f28544", "rgba(242, 133, 68, 0.22)", "rgba(242, 133, 68, 0.12)");

      // Outer dashed AABB comparison box
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1;
      drawIsoBox(ctx, cx, cy, sc, angle, -1.55, -0.85, -0.85, 1.6, 1.3, 0.85, "rgba(255, 155, 145, 0.45)", null, null);
      ctx.restore();

      // Hull callouts
      const p0 = isoProject(-0.95, 1.45, 0, angle, cx, cy, sc);
      const p1 = isoProject(0.95, 0.3, 0, angle, cx, cy, sc);
      ctx.font = '11px "JetBrains Mono", monospace';
      ctx.fillStyle = "#7ce0cc";
      ctx.fillText("UCX_00", p0[0] - 20, p0[1]);
      ctx.fillStyle = "#f28544";
      ctx.fillText("UCX_01", p1[0] - 12, p1[1]);

      drawHudPanel(ctx, 344, 48, 212, 212, "HULLYEAH CONDITION", [
        "Repair     -> Watertight",
        "UV + Bake  -> ORM 1024px",
        "Collision  -> 2x UCX_*",
        "WASM Size  -> 903 KB (MIT)",
        "Target     -> Rapier + Jolt"
      ], "#7ce0cc");
    } else if (stage === "bonedry") {
      // Animated kinematic 3-joint articulated arm + swept-CCD check arc
      ctx.save();
      const bx = 112;
      const by = 225;
      const a1 = -0.95 + Math.sin(t * 1.4) * 0.35;
      const a2 = a1 + 0.85 + Math.cos(t * 1.4) * 0.42;
      const a3 = a2 - 0.5 + Math.sin(t * 2.1) * 0.25;

      const j1x = bx + Math.cos(a1) * 90;
      const j1y = by + Math.sin(a1) * 90;
      const j2x = j1x + Math.cos(a2) * 78;
      const j2y = j1y + Math.sin(a2) * 78;
      const j3x = j2x + Math.cos(a3) * 44;
      const j3y = j2y + Math.sin(a3) * 44;

      // Ground datum
      ctx.strokeStyle = "rgba(165, 195, 245, 0.4)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(46, by + 16);
      ctx.lineTo(310, by + 16);
      ctx.stroke();

      // Swept arc envelope
      ctx.strokeStyle = "rgba(124, 224, 204, 0.35)";
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.arc(bx, by, 90, -1.5, -0.45);
      ctx.stroke();
      ctx.setLineDash([]);

      // Rigid bone links
      const links = [[bx, by, j1x, j1y], [j1x, j1y, j2x, j2y], [j2x, j2y, j3x, j3y]];
      links.forEach(([x1, y1, x2, y2], idx) => {
        ctx.strokeStyle = idx === 2 ? "#f28544" : "#9bc1ff";
        ctx.lineWidth = 8 - idx * 2;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      });

      // Joints
      [[bx, by], [j1x, j1y], [j2x, j2y], [j3x, j3y]].forEach(([jx, jy], idx) => {
        ctx.fillStyle = "#172038";
        ctx.strokeStyle = idx === 3 ? "#f28544" : "#7ce0cc";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(jx, jy, idx === 0 ? 8 : 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      });
      ctx.restore();

      drawHudPanel(ctx, 344, 48, 212, 212, "BONEDRY KINEMATICS", [
        "Solver     -> XPBD + IK",
        "Collision  -> Swept-CCD",
        "Export     -> Skinned GLB",
        "Joint Cap  -> <=128 GPU",
        "WASM Size  -> 2.14 MB"
      ], "#7ce0cc");
    } else if (stage === "jolteon") {
      // Studio path tracer camera frustum + rays + OpenPBR sphere
      const camX = 56;
      const camY = 175;
      const objX = 230;
      const objY = 165;

      // Key light & rim light
      const lights = [[160, 56, "#f2b84b", "KEY"], [286, 78, "#7ce0cc", "RIM"]];
      lights.forEach(([lx, ly, col, lbl]) => {
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.4;
        ctx.strokeRect(lx - 14, ly - 8, 28, 16);
        ctx.font = '10px "JetBrains Mono", monospace';
        ctx.fillStyle = col;
        ctx.fillText(lbl, lx - 10, ly - 13);

        // Bounce ray to subject
        ctx.strokeStyle = col;
        ctx.globalAlpha = 0.45;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(lx, ly + 8);
        ctx.lineTo(objX, objY - 26);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
      });

      // Camera frustum cone
      ctx.fillStyle = "rgba(242, 133, 68, 0.10)";
      ctx.strokeStyle = "#f28544";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(camX + 18, camY);
      ctx.lineTo(objX + 35, objY - 68);
      ctx.lineTo(objX + 35, objY + 68);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Camera icon
      ctx.fillStyle = "#f28544";
      ctx.fillRect(camX - 10, camY - 11, 26, 22);

      // Shaded OpenPBR orb
      const grad = ctx.createRadialGradient(objX - 16, objY - 16, 6, objX, objY, 44);
      grad.addColorStop(0, "#eef5ff");
      grad.addColorStop(0.35, "#78a4e8");
      grad.addColorStop(0.85, "#23365e");
      grad.addColorStop(1, "#131c33");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(objX, objY, 42, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#9bc1ff";
      ctx.lineWidth = 1.4;
      ctx.stroke();

      drawHudPanel(ctx, 344, 48, 212, 212, "JOLTEON RENDER", [
        "Mode       -> OpenPBR PT",
        "Tonemap    -> AgX",
        "Strict     -> 9/9 PASS",
        "Footprint  -> 479 KB WASM",
        "Status     -> Source v0.1"
      ], "#f28544");
    } else {
      // Rootcause terrain heightfield + eroded river + graded architectural pad
      const cx = 178;
      const cy = 175;
      const sc = 25;
      const grid = 6;
      ctx.lineWidth = 1.15;
      for (let gx = -grid; gx <= grid; gx++) {
        ctx.strokeStyle = gx === 0 ? "#7ce0cc" : "rgba(130, 175, 240, 0.38)";
        ctx.beginPath();
        for (let gz = -grid; gz <= grid; gz++) {
          const pad = Math.abs(gx - 1) <= 1 && Math.abs(gz - 1) <= 1;
          const elev = pad ? 0.65 : Math.sin(gx * 0.55) * Math.cos(gz * 0.45) * 0.9 + Math.max(0, 1.3 - Math.hypot(gx + 2, gz + 2) * 0.35);
          const p = isoProject(gx * 0.72, elev, gz * 0.72, 0.55, cx, cy, sc);
          if (gz === -grid) ctx.moveTo(p[0], p[1]);
          else ctx.lineTo(p[0], p[1]);
        }
        ctx.stroke();
      }
      for (let gz = -grid; gz <= grid; gz++) {
        ctx.strokeStyle = "rgba(130, 175, 240, 0.30)";
        ctx.beginPath();
        for (let gx = -grid; gx <= grid; gx++) {
          const pad = Math.abs(gx - 1) <= 1 && Math.abs(gz - 1) <= 1;
          const elev = pad ? 0.65 : Math.sin(gx * 0.55) * Math.cos(gz * 0.45) * 0.9 + Math.max(0, 1.3 - Math.hypot(gx + 2, gz + 2) * 0.35);
          const p = isoProject(gx * 0.72, elev, gz * 0.72, 0.55, cx, cy, sc);
          if (gx === -grid) ctx.moveTo(p[0], p[1]);
          else ctx.lineTo(p[0], p[1]);
        }
        ctx.stroke();
      }
      // Graded pad highlight
      drawIsoBox(ctx, cx, cy, sc, 0.55, 0.0, 0.65, 0.0, 1.44, 1.15, 1.44, "#f28544", "rgba(242, 133, 68, 0.28)", "rgba(242, 133, 68, 0.16)");

      drawHudPanel(ctx, 344, 48, 212, 212, "ROOTCAUSE WORLDS", [
        "Biomes     -> 14 WWF",
        "Flora      -> 15 species",
        "Pad Snap   -> < 1e-12 m",
        "WASM Size  -> 1.85 MB",
        "Status     -> Defer v0.1"
      ], "#9bc1ff");
    }
  }

  function drawHudPanel(ctx, x, y, w, h, title, lines, accent) {
    ctx.fillStyle = "rgba(18, 27, 49, 0.92)";
    ctx.strokeStyle = "rgba(145, 175, 230, 0.35)";
    ctx.lineWidth = 1;
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);

    ctx.fillStyle = accent;
    ctx.font = '600 10.5px "JetBrains Mono", monospace';
    ctx.fillText(title, x + 12, y + 22);

    ctx.strokeStyle = "rgba(145, 175, 230, 0.25)";
    ctx.beginPath();
    ctx.moveTo(x + 12, y + 32);
    ctx.lineTo(x + w - 12, y + 32);
    ctx.stroke();

    ctx.fillStyle = "#d9e4f8";
    ctx.font = '10px "JetBrains Mono", monospace';
    lines.forEach((line, idx) => {
      ctx.fillText(line, x + 12, y + 58 + idx * 29);
    });
  }

  /* ------------------------------------------------------------------------
     6. Diagnostic Panel 1: Interactive Archway Collider Walk Simulation
     ------------------------------------------------------------------------ */

  const colliderCanvas = document.getElementById("collider-canvas");
  const colliderModeButtons = document.querySelectorAll("[data-collider-mode]");
  const colliderStatusText = document.getElementById("collider-status-text");
  const colliderReplayBtn = document.getElementById("collider-replay");

  let walkProgress = REDUCED_MOTION ? 1 : 0;

  function drawColliderScene() {
    const W = 540;
    const H = 300;
    const ctx = setupHiDpiCanvas(colliderCanvas, W, H);

    // Drafting paper background
    ctx.fillStyle = "#fcfdfe";
    ctx.fillRect(0, 0, W, H);

    // Faint drafting grid
    ctx.strokeStyle = "rgba(50, 75, 120, 0.08)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 24; x < W; x += 24) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, H);
    }
    for (let y = 24; y < H; y += 24) {
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
    }
    ctx.stroke();

    const groundY = 245;
    // Floor datum
    ctx.strokeStyle = "#324468";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(28, groundY);
    ctx.lineTo(W - 28, groundY);
    ctx.stroke();

    // Archway dimensions (side-elevation + depth cutaway)
    const archX = 215;
    const archW = 156;
    const pillarW = 36;
    const lintelH = 44;
    const archTopY = 66;
    const openingTopY = archTopY + lintelH;

    // Draw visual stone archway geometry (3 parts: left pillar, right pillar, top lintel)
    ctx.fillStyle = "#dce3ee";
    ctx.strokeStyle = "#2b3b5c";
    ctx.lineWidth = 1.6;
    // Left pillar
    ctx.fillRect(archX, openingTopY, pillarW, groundY - openingTopY);
    ctx.strokeRect(archX, openingTopY, pillarW, groundY - openingTopY);
    // Right pillar
    ctx.fillRect(archX + archW - pillarW, openingTopY, pillarW, groundY - openingTopY);
    ctx.strokeRect(archX + archW - pillarW, openingTopY, pillarW, groundY - openingTopY);
    // Top lintel
    ctx.fillRect(archX - 8, archTopY, archW + 16, lintelH);
    ctx.strokeRect(archX - 8, archTopY, archW + 16, lintelH);

    // Doorway pass-through interior hatch label
    ctx.fillStyle = "rgba(65, 90, 130, 0.55)";
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.fillText("OPENING", archX + pillarW + 20, openingTopY + 26);

    if (state.colliderMode === "aabb") {
      // Single giant 8-corner AABB covering entire archway + opening
      ctx.fillStyle = "rgba(216, 78, 42, 0.18)";
      ctx.strokeStyle = "#cc4624";
      ctx.lineWidth = 2.2;
      ctx.setLineDash([6, 4]);
      ctx.fillRect(archX - 8, archTopY, archW + 16, groundY - archTopY);
      ctx.strokeRect(archX - 8, archTopY, archW + 16, groundY - archTopY);
      ctx.setLineDash([]);

      // 8-corner dots
      [
        [archX - 8, archTopY],
        [archX + archW + 8, archTopY],
        [archX - 8, groundY],
        [archX + archW + 8, groundY]
      ].forEach(([cx, cy]) => {
        ctx.fillStyle = "#cc4624";
        ctx.beginPath();
        ctx.arc(cx, cy, 4, 0, Math.PI * 2);
        ctx.fill();
      });

      ctx.fillStyle = "#b53818";
      ctx.font = '600 11px "JetBrains Mono", monospace';
      ctx.fillText("SOLID AABB COLLIDER (8 BOX CORNERS)", archX - 24, archTopY - 12);
    } else {
      // Hullyeah UCX_* convex hulls hugging each solid component cleanly
      const hulls = [
        { x: archX - 8, y: archTopY, w: archW + 16, h: lintelH, label: "UCX_00" },
        { x: archX, y: openingTopY, w: pillarW, h: groundY - openingTopY, label: "UCX_01" },
        { x: archX + archW - pillarW, y: openingTopY, w: pillarW, h: groundY - openingTopY, label: "UCX_02" }
      ];
      hulls.forEach((h) => {
        ctx.fillStyle = "rgba(38, 138, 122, 0.18)";
        ctx.strokeStyle = "#1d7a6c";
        ctx.lineWidth = 2;
        ctx.fillRect(h.x, h.y, h.w, h.h);
        ctx.strokeRect(h.x, h.y, h.w, h.h);
      });
      ctx.fillStyle = "#14665a";
      ctx.font = '600 11px "JetBrains Mono", monospace';
      ctx.fillText("HULLYEAH UCX_00 / UCX_01 / UCX_02 HULLS", archX - 30, archTopY - 12);
    }

    // Player capsule walk animation
    const startX = 76;
    const stopAabbX = archX - 28;
    const endUcxX = 456;
    const targetX = state.colliderMode === "aabb" ? stopAabbX : endUcxX;
    const eased = 1 - Math.pow(1 - Math.min(walkProgress, 1), 3);
    const px = startX + (targetX - startX) * eased;
    const capH = 74;
    const capR = 14;
    const capTopY = groundY - capH;

    // Motion trail arrow
    ctx.strokeStyle = state.colliderMode === "aabb" ? "rgba(204, 70, 36, 0.45)" : "rgba(29, 122, 108, 0.55)";
    ctx.lineWidth = 1.5;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(startX, groundY - 36);
    ctx.lineTo(px - 18, groundY - 36);
    ctx.stroke();
    ctx.setLineDash([]);

    // Draw player capsule
    ctx.fillStyle = state.colliderMode === "aabb" && walkProgress > 0.82 ? "#cc4624" : "#223663";
    ctx.beginPath();
    ctx.roundRect(px - capR, capTopY, capR * 2, capH, capR);
    ctx.fill();
    ctx.fillStyle = "#fcfdfe";
    ctx.font = '600 9.5px "JetBrains Mono", monospace';
    ctx.fillText("P1", px - 6, groundY - 34);

    // Impact or clearance callout
    if (walkProgress > 0.82) {
      if (state.colliderMode === "aabb") {
        // Collision spark bars
        ctx.strokeStyle = "#cc4624";
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(archX - 10, groundY - 56);
        ctx.lineTo(archX - 10, groundY - 18);
        ctx.stroke();

        ctx.fillStyle = "#fce7e1";
        ctx.strokeStyle = "#cc4624";
        ctx.lineWidth = 1.2;
        ctx.fillRect(36, 98, 146, 36);
        ctx.strokeRect(36, 98, 146, 36);
        ctx.fillStyle = "#a32e12";
        ctx.font = '600 10.5px "JetBrains Mono", monospace';
        ctx.fillText("BLOCKED AT WALL", 48, 120);
      } else {
        ctx.fillStyle = "#dff4ef";
        ctx.strokeStyle = "#1d7a6c";
        ctx.lineWidth = 1.2;
        ctx.fillRect(388, 98, 128, 36);
        ctx.strokeRect(388, 98, 128, 36);
        ctx.fillStyle = "#14665a";
        ctx.font = '600 10.5px "JetBrains Mono", monospace';
        ctx.fillText("WALKED THROUGH", 400, 120);
      }
    }
  }

  colliderModeButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      state.colliderMode = btn.dataset.colliderMode;
      colliderModeButtons.forEach((b) => {
        const active = b.dataset.colliderMode === state.colliderMode;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-pressed", String(active));
      });
      colliderStatusText.innerHTML =
        state.colliderMode === "aabb"
          ? "Player blocked: <code>createGameColliderCandidate3D</code> emits only the 8 bounding-box corners, sealing the archway opening."
          : "Player walks cleanly through: Hullyeah <code>decompose(per_part=true)</code> emits tight <code>UCX_*</code> hulls around each pillar and lintel.";
      walkProgress = REDUCED_MOTION ? 1 : 0;
      drawColliderScene();
    });
  });

  colliderReplayBtn.addEventListener("click", () => {
    walkProgress = 0;
    drawColliderScene();
  });

  /* ------------------------------------------------------------------------
     7. Diagnostic Tabs, Charts, Code Compare & glTF Matrix
     ------------------------------------------------------------------------ */

  const diagTabs = document.querySelectorAll(".diag-tab");
  const diagPanels = document.querySelectorAll(".diag-panel");

  function setDiagTab(id) {
    state.diagTab = id;
    diagTabs.forEach((tab) => {
      const active = tab.dataset.diag === id;
      tab.classList.toggle("is-active", active);
      tab.setAttribute("aria-selected", String(active));
    });
    diagPanels.forEach((panel) => {
      const active = panel.id === `diag-panel-${id}`;
      panel.classList.toggle("is-active", active);
      panel.hidden = !active;
    });
    if (id === "colliders") {
      walkProgress = REDUCED_MOTION ? 1 : 0;
      drawColliderScene();
    }
  }

  diagTabs.forEach((tab) => {
    tab.addEventListener("click", () => setDiagTab(tab.dataset.diag));
  });

  function renderBenchChart() {
    const data = BENCHMARKS[state.benchMode];
    const maxVal = Math.max(...data.rows.map((r) => r.value));
    const el = document.getElementById("bench-chart");
    const foot = document.getElementById("bench-footnote");

    el.innerHTML = data.rows
      .map((row) => {
        const pct = Math.max(1.2, (row.value / maxVal) * 100);
        const cls = row.kind === "new" ? "is-new" : row.kind === "wasm" ? "is-wasm" : "";
        return `
          <div class="bar-row">
            <div class="bar-head">
              <span class="bar-name">${escapeHtml(row.name)}</span>
              <span class="bar-val">${escapeHtml(row.display)}</span>
            </div>
            <div class="bar-track">
              <div class="bar-fill ${cls}" style="width: ${pct.toFixed(2)}%"></div>
            </div>
          </div>`;
      })
      .join("");
    foot.textContent = data.footnote;
  }

  document.querySelectorAll("[data-bench-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.benchMode = btn.dataset.benchMode;
      document.querySelectorAll("[data-bench-mode]").forEach((b) => {
        const active = b.dataset.benchMode === state.benchMode;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-pressed", String(active));
      });
      renderBenchChart();
    });
  });

  function renderAuthorCompare() {
    const data = AUTHOR_COMPARISONS[state.authorMode];
    const el = document.getElementById("author-compare");
    const foot = document.getElementById("author-footnote");
    el.innerHTML = `
      <div class="code-pane">
        <div class="code-pane-head"><span>${escapeHtml(data.leftTitle)}</span></div>
        <pre><code>${escapeHtml(data.leftCode)}</code></pre>
        <div class="code-pane-stat">${escapeHtml(data.leftStat)}</div>
      </div>
      <div class="code-pane">
        <div class="code-pane-head"><span>${escapeHtml(data.rightTitle)}</span></div>
        <pre><code>${escapeHtml(data.rightCode)}</code></pre>
        <div class="code-pane-stat">${escapeHtml(data.rightStat)}</div>
      </div>`;
    foot.textContent = data.footnote;
  }

  document.querySelectorAll("[data-author-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.authorMode = btn.dataset.authorMode;
      document.querySelectorAll("[data-author-mode]").forEach((b) => {
        const active = b.dataset.authorMode === state.authorMode;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-pressed", String(active));
      });
      renderAuthorCompare();
    });
  });

  function renderGltfMatrix() {
    const rows = GLTF_PROFILES[state.gltfTarget];
    const el = document.getElementById("gltf-matrix");
    el.innerHTML = rows
      .map(
        (r) => `
      <div class="gltf-row">
        <span class="gltf-feat">${escapeHtml(r.feat)}</span>
        <span class="status-badge status-${r.status}">${escapeHtml(r.badge)}</span>
        <span class="gltf-action">${escapeHtml(r.action)}</span>
      </div>`
      )
      .join("");
  }

  document.querySelectorAll("[data-gltf-target]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.gltfTarget = btn.dataset.gltfTarget;
      document.querySelectorAll("[data-gltf-target]").forEach((b) => {
        const active = b.dataset.gltfTarget === state.gltfTarget;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-pressed", String(active));
      });
      renderGltfMatrix();
    });
  });

  /* ------------------------------------------------------------------------
     8. Section 2: Engine-by-Engine Master-Detail Workbench
     ------------------------------------------------------------------------ */

  const engineRailEl = document.getElementById("engine-rail");
  const engineDetailEl = document.getElementById("engine-detail");

  function renderEngineRail() {
    engineRailEl.innerHTML = ENGINES.map((eng) => {
      const active = eng.id === state.selectedEngine;
      return `
        <button type="button" class="rail-item ${active ? "is-active" : ""}" role="tab" aria-selected="${active}" data-engine-id="${eng.id}">
          <div class="rail-top">
            <span class="rail-name">${escapeHtml(eng.name)}</span>
            <span class="rail-rank">${escapeHtml(eng.rank)}</span>
          </div>
          <span class="rail-sub">${escapeHtml(eng.stage)} · ${escapeHtml(eng.version)}</span>
          <div class="rail-foot">
            <span class="pill ${eng.licenseClass}">${escapeHtml(eng.license)}</span>
            <span class="rail-size">${escapeHtml(eng.wasmSize)}</span>
          </div>
        </button>`;
    }).join("");

    engineRailEl.querySelectorAll(".rail-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.selectedEngine = btn.dataset.engineId;
        renderEngineRail();
        renderEngineDetail();
        if (btn.dataset.engineId !== "planner") {
          selectHeroStage(btn.dataset.engineId, false);
        }
      });
    });
  }

  function renderEngineDetail() {
    const eng = ENGINES.find((e) => e.id === state.selectedEngine) || ENGINES[0];
    const prof = PROFILES[state.profile];
    const profMode = prof.modes[eng.id] || { text: "Optional", tone: "muted" };

    engineDetailEl.innerHTML = `
      <div class="ed-header">
        <div>
          <h3>${escapeHtml(eng.name)} <span class="mono" style="font-size:0.88rem;font-weight:500;color:var(--ink-muted)">${escapeHtml(eng.version)}</span></h3>
          <p class="ed-tagline">${escapeHtml(eng.tagline)}</p>
        </div>
        <div class="ed-badges">
          <span class="pill ${eng.licenseClass}">${escapeHtml(eng.license)}</span>
          <span class="pill pill-py">${escapeHtml(eng.rank)}</span>
        </div>
      </div>

      <div class="ed-profile-bar">
        <span>Active deployment profile: <strong>${escapeHtml(prof.label)}</strong></span>
        <span class="mono" style="font-size:0.8rem;font-weight:600">${escapeHtml(profMode.text)}</span>
      </div>

      <div class="ed-specs">
        <div class="ed-spec">
          <span class="ed-spec-label">Native / WASM Size</span>
          <span class="ed-spec-val">${escapeHtml(eng.nativeSize)} / ${escapeHtml(eng.wasmSize)}</span>
        </div>
        <div class="ed-spec">
          <span class="ed-spec-label">Verified Distribution</span>
          <span class="ed-spec-val">${escapeHtml(eng.packaging)}</span>
        </div>
        <div class="ed-spec">
          <span class="ed-spec-label">Replaces / Augments</span>
          <span class="ed-spec-val">${escapeHtml(eng.replaces)}</span>
        </div>
      </div>

      <div class="ed-two-col">
        <div class="ed-block">
          <h4>${escapeHtml(eng.codeLabel)}</h4>
          <pre class="ed-code"><code>${escapeHtml(eng.code)}</code></pre>
        </div>
        <div class="ed-block">
          <h4>NodeTool Wiring Points</h4>
          <ul class="ed-list">
            ${eng.wiring.map((w) => `<li>${w}</li>`).join("")}
          </ul>
        </div>
      </div>

      <div class="ed-caveat">
        <strong>Verified Caveat &amp; Boundary</strong>
        ${escapeHtml(eng.caveat)}
      </div>`;
  }

  /* ------------------------------------------------------------------------
     9. Section 3: 4-Layer Architecture Explorer
     ------------------------------------------------------------------------ */

  const archStackBtns = document.querySelectorAll("#arch-stack .arch-layer");
  const archInspectorEl = document.getElementById("arch-inspector");

  function renderArchLayer() {
    const data = ARCH_LAYERS[state.archLayer];
    archStackBtns.forEach((btn) => {
      const active = btn.dataset.layer === state.archLayer;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", String(active));
    });

    archInspectorEl.innerHTML = `
      <div class="ai-head">
        <h3>${escapeHtml(data.title)}</h3>
        <p>${escapeHtml(data.desc)}</p>
      </div>
      <div class="ai-files">
        ${data.files.map((f) => `<code>${escapeHtml(f)}</code>`).join("")}
      </div>
      <ul class="ed-list">
        ${data.points.map((pt) => `<li>${escapeHtml(pt)}</li>`).join("")}
      </ul>
      <div class="ai-snippet-wrap">
        <div class="ai-snippet-bar">
          <span>${escapeHtml(data.snippetTitle)}</span>
          <button type="button" class="copy-btn" id="copy-arch-snippet">Copy</button>
        </div>
        <pre class="ai-snippet"><code>${escapeHtml(data.snippet)}</code></pre>
      </div>`;

    const copyBtn = document.getElementById("copy-arch-snippet");
    copyBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(data.snippet);
        copyBtn.textContent = "Copied";
        setTimeout(() => {
          copyBtn.textContent = "Copy";
        }, 1600);
      } catch {
        copyBtn.textContent = "Select to copy";
      }
    });
  }

  archStackBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      state.archLayer = btn.dataset.layer;
      renderArchLayer();
    });
  });

  /* ------------------------------------------------------------------------
     10. Section 5: Interactive Phased Roadmap
     ------------------------------------------------------------------------ */

  const roadmapTrackEl = document.getElementById("roadmap-track");
  const roadmapDetailEl = document.getElementById("roadmap-detail");

  function renderRoadmap() {
    roadmapTrackEl.innerHTML = ROADMAP.map((p) => {
      const active = p.id === state.roadmapPhase;
      return `
        <button type="button" class="phase-btn ${active ? "is-active" : ""}" role="tab" aria-selected="${active}" data-phase="${p.id}">
          <span class="pb-code">${escapeHtml(p.code)}</span>
          <span class="pb-title">${escapeHtml(p.title)}</span>
          <span class="pb-time">${escapeHtml(p.time)}</span>
        </button>`;
    }).join("");

    roadmapTrackEl.querySelectorAll(".phase-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.roadmapPhase = btn.dataset.phase;
        renderRoadmap();
      });
    });

    const cur = ROADMAP.find((p) => p.id === state.roadmapPhase) || ROADMAP[0];
    roadmapDetailEl.innerHTML = `
      <div class="rd-main">
        <h3>${escapeHtml(cur.code)}: ${escapeHtml(cur.title)}</h3>
        <p>${escapeHtml(cur.summary)}</p>
        <ul class="ed-list">
          ${cur.deliverables.map((d) => `<li>${escapeHtml(d)}</li>`).join("")}
        </ul>
      </div>
      <div class="rd-side">
        <div class="rd-box">
          <h4>Touched NodeTool Paths</h4>
          <ul>
            ${cur.files.map((f) => `<li><code>${escapeHtml(f)}</code></li>`).join("")}
          </ul>
        </div>
        <div class="rd-box">
          <h4>Verification Gates</h4>
          <ul>
            ${cur.gates.map((g) => `<li>${escapeHtml(g)}</li>`).join("")}
          </ul>
        </div>
      </div>`;
  }

  /* ------------------------------------------------------------------------
     11. Animation Loop (Honors prefers-reduced-motion)
     ------------------------------------------------------------------------ */

  let lastTs = 0;
  function tick(ts) {
    const dt = lastTs ? Math.min((ts - lastTs) / 1000, 0.05) : 0.016;
    lastTs = ts;

    heroAnimTime += dt;
    drawHeroFrame(heroAnimTime);

    if (state.diagTab === "colliders" && walkProgress < 1) {
      walkProgress = Math.min(1, walkProgress + dt * 0.62);
      drawColliderScene();
    }

    requestAnimationFrame(tick);
  }

  /* ------------------------------------------------------------------------
     12. Initial Render
     ------------------------------------------------------------------------ */

  renderEngineRail();
  renderProfile();
  selectHeroStage("hullyeah", false);
  renderBenchChart();
  renderAuthorCompare();
  renderGltfMatrix();
  renderArchLayer();
  renderRoadmap();
  drawColliderScene();
  drawHeroFrame(heroAnimTime);

  if (!REDUCED_MOTION) {
    requestAnimationFrame(tick);
  }
})();
