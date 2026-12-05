---
name: native-game
description: "Build or revise a playable web game or native C++/Luau/Jolt game in NodeTool: create and edit the document, generate and install art and audio, playtest and autoplay a route, capture frames, publish, and prepare a standalone web build. Also the entry point for making a game look or feel better. For a glTF model use nodetool-3d-scene. For nodetool.games calls inside a code action use api-games."
featured: true
---

# Build a native game

## Choose the engine

NodeTool has two game engines with separate tools and documents.

- **Web engine, the default.** Use it for every new game unless the user asks
  for a native C++ build. Its tools are `create_native_game`,
  `edit_native_game`, `playtest_native_game`, `autoplay_native_game`,
  `capture_native_game_frame`, `generate_game_asset` and
  `publish_native_game`. It runs in the editor, and § Web engine below holds its
  build loop, its assertions and its performance gate.
- **Native C++ engine (`engine: "native-cpp-1"`).** Use it only when the user
  asks for a native C++, Luau or Jolt game or a standalone desktop player, or
  when the game already has `engine: "native-cpp-1"`. Its tools are the
  `native_cpp_game_*` family in § Native C++ engine. Capture, bench and export
  need an installed native player. The family has no autoplay, no asset
  generation and no publish step: generate art with the media tools and
  install the file with `native_cpp_game_install_asset`.

The two engines use different document envelopes and schema versions, so keep
a game on the engine it was created with and never copy fields between them.

Load `game-direction` before the first edit of a new game, an art overhaul, or
a game that plays but feels flat. Lock its style string, layer plan, feel
parameters, and pacing sheet, then keep later edits and asset prompts
consistent with that spec. Load `native-game-reference` when an edit needs
script hooks, events, lighting, effects, particles, 3D rendering, the audio mix,
animation graphs, input bindings, the HUD tree or performance fields. Load
`native-game-performance` before building a 3D game and before reporting any
game as done. Load `api-games` before calling `nodetool.games` from a code
action.

## Native C++ engine

For `engine: "native-cpp-1"`, use the
`native_cpp_game_*` tools. Native 3D uses schema version 4 and Jolt physics. Native 2D uses schema version 5 and the ported TypeScript swept AABB solver. Both use **Luau (`0.748`)** scripts,
and support the native Qt player or a static WebAssembly browser player.
Always set explicit `language: "luau"` on every `scripts[]` entry (`native-cpp-1` executes Luau `0.748` exclusively; older v4/v5 documents with omitted or `"js"` language decode cleanly to preserve source bytes and return an explicit migration diagnostic until migrated to Luau).

1. Call `native_cpp_game_schema {dimension: "2d" | "3d"}` for admitted document and script command
   schemas and installed runtime capabilities. Do not invent component fields.
2. Call `native_cpp_game_create {project_id, workspace_id, document}`. The host
   assigns the game ID and revision. Keep the returned `game_id` and revision.
3. Inspect with `native_cpp_game_get {game_id}`. Outline supports `offset`,
   `limit`, and selected `fields`. Use `view: "entity", entity_id` or
   `view: "script", script_id` for focused changes.
4. Apply `native_cpp_game_edit {game_id, expected_revision, operations}`. These
   are typed native operations such as `setScript`, `addEntity`, and `setTitle`.
   A stale revision returns `status: "conflict"`. Read the accepted state and
   deliberately rebuild the edit before retrying. Invalid scripts leave the
   saved revision unchanged.
5. Install prepared workspace files with `native_cpp_game_install_asset
   {game_id, expected_revision, asset_id, source_path, kind}`. Source paths are
   relative to the game's authorized workspace. The host computes the digest
   and immutable storage path. Bind the returned asset ID through an edit.
6. Prove gameplay with `native_cpp_game_simulate {game_id, ticks, seed, inputs,
   assertions, verify_replay: true}`. Inputs are one JSON action frame per tick.
   Assertions use `{tick, path: ["score"], equals: 1}` or another committed frame
   path. Read `report.valid`, failures, and replay verification before reporting
   success. Source errors return entity, behavior, hook, and tick diagnostics.
7. Render with `native_cpp_game_capture {game_id, ticks, seed, inputs}` and view
   the returned image reference directly before judging appearance. Capture
   needs an installed native player and graphics backend.
8. Measure with `native_cpp_game_bench {game_id, ticks, warmup, seed, inputs}`.
   Export with `native_cpp_game_export {game_id, target: "desktop"}` for a
   standalone desktop player or `target: "web"` for a static browser player.
   Desktop is the default. Both return a workspace artifact. Web export needs
   the installed native browser runtime profile and refuses unavailable files.

Native 2D uses the TypeScript component names `body2d`, `collider2d`, `sprite`,
`animator`, `tilemap`, `camera2d`, `lighting`, and `light2d`. Transforms are
`{x,y,rotation,scaleX,scaleY}` with radians and Y-up world units. Script vectors
are `{x,y}`. Use the returned 2D command declarations. Three-coordinate vectors,
quaternions, capsule characters, and impulses are rejected. The shared tools
choose transaction defaults from the stored document dimension. Preserve the
engine envelope when saving. Web engine documents remain on their existing route.

Native 2D `move` accepts a direction only. It rejects `jump`; implement an
explicit jump by checking the committed `grounded` state and issuing
`setVelocity {velocity:{x,y}}`. Static platform velocity carries and pushes
kinematic bodies. `setPosition` teleports and does not carry riders. Physics
ancestors must be fixed translations with unit scale and zero rotation.
Scene `gravity`, `lighting`, and `backgrounds` override document defaults.
`healthEntityId` selects the HUD health source. Prepared image assets can specify
`sampling`, normalized `pivot`, and `trim` metadata. `setVisual` changes frame,
tint, opacity, flip, rotation, and positive visual scales without changing physics.
An audio command's optional `position:{x,y}` is an explicit world-space source.

The CLI creates a prepared 2D course with `nodetool game native create <directory>
--dimension 2d`. It includes an owned atlas and WAV, tile collisions, a moving
platform, a one-way platform, collectible, gate, HUD, lighting, and backgrounds.

### Luau scripts (`native-cpp-1`)

Every native script entry in `document.scripts[]` and every `setScript`
operation should declare `language: "luau"` explicitly. A Luau script returns a
table of lifecycle hooks. This one is for native 3D, where a vector is an
array of three numbers:

```lua
return {
  onStart = function(ctx)
    ctx.state.score = 0
  end,

  onFixedUpdate = function(ctx)
    local actions = ctx.input.actions
    local moveRight = (actions ~= nil and actions.right == true) and 1 or 0
    local moveLeft = (actions ~= nil and actions.left == true) and 1 or 0
    local dirX = moveRight - moveLeft
    if dirX ~= 0 then
      ctx.command({ kind = "setVelocity", velocity = { dirX * 5, 0, 0 } })
    end
  end,
}
```

Native 2D rejects three-coordinate vectors. The same movement in 2D sends
`{x, y}` tables:

```lua
return {
  onFixedUpdate = function(ctx)
    local actions = ctx.input.actions
    local dirX = ((actions ~= nil and actions.right == true) and 1 or 0)
      - ((actions ~= nil and actions.left == true) and 1 or 0)
    if dirX ~= 0 then
      ctx.command({ kind = "move", direction = { x = dirX, y = 0 } })
    end
  end,
}
```

Host APIs available in Luau hooks:

- `ctx.tick`, `ctx.state`, `ctx.input`, `ctx.props`, `ctx.events`, `ctx.queryResults`, and `ctx.camera` (3D).
- `ctx.world.get(id)` returns a deeply frozen entity table or `nil`. `ctx.world.query(q)` queues a spatial query whose result arrives next tick in `ctx.queryResults`.
- `ctx.command(cmd)` and `ctx.log(...)` emit validated commands and diagnostics.
- `ctx.random()` and `math.random()` advance the session's deterministic LCG stream.
- `after(ticks, name)`, `every(ticks, name)`, and `cancelTimer(name)` are host globals for named tick timers.
- `ctx.null`, `ctx.array(t?)`, `ctx.object(t?)`, and `ctx.sortedKeys(t)` preserve JSON `null`, empty `[]` vs `{}` round trips, and deterministic dictionary key order.

Avoid these Luau pitfalls:

- Arrays are 1-based (`#list`, `list[1]`, `ipairs`).
- Declare every variable with `local`. Undeclared global writes raise `SCRIPT_ERROR` in the locked `_ENV` sandbox.
- Use `~=` for inequality rather than `!=`.
- Check `ctx.input.actions ~= nil` before indexing because `actions` is `nil` on idle frames.
- Assign `ctx.null` to store JSON `null` (`nil` deletes table keys).

Load `native-game-reference` § Native Luau scripting for full hook order, timer, save/load, and 2D/3D command examples.

For a game already open in the native editor, `native_cpp_game_editor
{game_id, request}` applies `inspect`, revisioned `transaction`, `undo`, `redo`,
`save`, `start`, `stop`, `step`, or `select`. The host configures the editor
connection. The tool refuses another game's editor. Editor saves use its local
file and conflict rules.

Simulation sessions and snapshots stay inside one tool call. Replay restores a
snapshot in the session that produced it. Importing a snapshot into another
session or a restarted worker is unsupported. Durable progress uses script JSON
commands such as `{kind:"save", scope:"progress", slot:"run", data:{level:2}}`
and `{kind:"load", scope:"progress", slot:"run"}`. Use `scope:"settings"` for
preferences. Load results enter `input.loaded` as `{scope,slot,data}` on a
committed recorded tick. Missing slots return `data:null`. These records contain
script data, not full-world snapshots. Browser storage uses IndexedDB and reports
unavailable persistence explicitly. Native 2D and 3D browser exports run the native WebAssembly
simulation. Serve the complete exported directory over HTTPS or localhost HTTP. Playing
needs WebAssembly, module workers, and WebGL2. Audio starts after a gesture.
No NodeTool server, provider key, SDK, or external CDN is required for play.


## Web engine

The default engine for a new game. Create and edit a versioned built-in game
document. The engine owns simulation, rendering, and web export. The default
document is a playable 2D top-down room.
Use `dimension: "3d"` for an exploration blockout with a capsule controller,
follow camera, ramps, a moving platform, a crate and scripted interactions.

## Build and revise

1. `create_native_game {project_id, name, dimension?}` creates a playable draft
   and returns its full id and current immutable revision. Resource ids may be
   full ids or exact 12-character prefixes.
2. `get_native_game {game_id, view: "outline"}` reads the compact draft outline.
   Use `view: "entity"` with `entity_id` for one entity or `view: "full"` for
   the whole document. `source: "revision"` reads an immutable revision.
3. `edit_native_game {game_id, base_updated_at?, ops}` applies ordered ops to
   the draft and validates the result atomically. Use the `draft_updated_at`
   from a read for compare-and-swap when an edit depends on that exact state.
   Invalid edits return an op index and field path. A generated level can
   replace the whole draft with `ops: [{op: "set_document", document}]`. The
   replacement preserves the stored game id and revision and supports undo.
4. Prove it plays.
   `playtest_native_game {game_id, inputs?, assertions?, capture_ticks?}` runs
   the draft for up to 18,000 ticks, subject to the wall time budget. An input
   can repeat with `ticks`. `justPressed` fires on the first repeated tick.
   `autoplay_native_game {game_id, target_prefix? | win?, player_id?, seed?,
   max_ticks?}` steers a supported 2D player and returns an executed `route`,
   observed win tick, target contacts, and authored level stats. It needs a
   player with a `movement` behavior, or a script player with `left` and
   `right` actions, and takes jump from a `jump`, `space` or `up` action. A
   prefix selects every matching authored collider, whose IDs must be unique
   across scenes. Win steering targets
   collectibles or an authored `win` or `victory` trigger. Other scripted goals
   need `target_prefix`. A failed steering search or exhausted budget does not
   prove the game impossible. Replay `route` as playtest `inputs` with the same
   seed, and check `route_complete` before accepting the replay. A target
   contact alone does not prove completion.
5. Assert what the replay proves. 2D playtests accept three forms, and any
   other returns `Unsupported assertion`:
   - `{event: "win", before_tick?}` requires an engine win or a scripted `win`
     or `victory` trigger. `{event: "<name>"}` requires that emitted event.
   - `{entity_id, near: {x, y, tolerance}, at_tick?}` checks a position.
   - `{no_script_errors: true}` fails on the first script error.
   3D playtests add `region`, `grounded` and `replay_matches` (see 3D authoring).
6. Look at it. `capture_native_game_frame {game_id, ticks?, sheet?}` renders up
   to eight frames and returns image refs (`asset_id`, `uri`), not pixels. Call
   `view_image` on each ref you judge, as a direct tool call, before reporting
   visual changes or polish. Inside a code action the pixels cannot arrive.
   `sheet: true` returns one contact sheet. Captures report `cancelled`,
   `wall_time_limited`, and `route_complete`. An interrupted capture returns
   only frames rendered before interruption.
7. Pass the performance gate before you report the game as done, and again at
   each milestone: blockout, art pass, effects pass. With a shell, run
   `nodetool game bench`, `nodetool game capture --fail-on-budget` and
   `nodetool game perf --fail-on-budget` on a route through the busiest part of
   the game, as `native-game-performance` describes. The game passes when all
   three exit 0. Report the measured tick p95, frame p95, draw calls and
   triangles. Without a shell, apply that skill's budgets and authoring rules
   and give the user the `nodetool game perf` command.
8. Generate assets (see Assets). Confirm scope before spending.
9. `publish_native_game {game_id, base_revision}` publishes the current draft
   only when the user asks. For an explicit `document`, pass the paired
   `draft_updated_at` returned by `get_native_game` as `base_updated_at`. On a
   conflict, read the draft and reconcile edits.
10. `build_native_game {game_id, revision?, target?}` writes a standalone web
    player for an owned revision under the project workspace and returns its
    path, only when the user asks. `target: "tauri"` writes a Tauri desktop app
    project instead, named after the game. It compiles to installers with
    `npm run build` where Rust is installed. `target: "expo"` writes an Expo
    project for iOS and Android that plays the game offline in a WebView. It
    runs with `npm install && npx expo start`. On a touch screen the 2D player adds a floating stick for
    `left`/`right`/`up`/`down` and one button per other input action, labeled
    with the action name. Installed media must still exist, match its recorded
    digest, and use a supported format.

## Build a complete document

Author a whole level in a code action with the `@nodetool-ai/sandbox-game` pack.
Read its signatures and an example with
`nodetool.packs.docs("@nodetool-ai/sandbox-game")` (the direct tool is
`get_sandbox_package_docs`). It exports `game`, `entity`, `script`,
`registerAssets`, `fill`, `plank`, `arc`, `constructGame` and `saveGame`. Asset
registration records bindings, and installation supplies the bytes.
`saveGame({name, document}, {games: nodetool.games, project_id})` creates a
game and saves the generated draft in one edit. To replace an existing draft,
pass `game_id` and its last-read `base_updated_at` instead of `project_id`.
`api-games` covers `constructGame` and retained rebuilds. Publish separately
when requested.

`list_example_games {query?}` discovers shipped references.
`get_example_game {slug: "kindle"}` reads its outline. Use `view: "entity"`
with `entity_id` to study the controller or `view: "full"` for the document.
Kindle is the platformer benchmark for layered art, aligned poses, terrain
edges, feel, and pacing. `install_example_game {project_id, slug}` copies a
bundle and its verified media into the project. A raw example document has
`package://` bindings. Install the bundle before editing it as a user game.

For a workflow-based brief, `design_game` writes its design and `build_game
{workflow_id, save?}` creates or selects the native game and stages its asset
graph. The graph's generated media are candidates until installed.

## Scripts during play

Edit an existing script through `edit_native_game` with an `update_behavior`
document op. Supply `entity_id`, `index` and `behavior: {source}` to preserve the
script limits. The editor compiles changed sources
during play and continues at the current tick with
existing script state. A compile failure keeps the previous source running and
reports the error in the Console. Only source edits apply during play. Use
**Restart from tick 0** to apply other draft changes or reset script state.
Changing between a function and lifecycle-object script requires a restart.

A successful reload starts a new replay checkpoint at the current tick. Saved
play states use the accepted script document. Earlier checkpoints belong to
older source code and cannot be loaded into the changed session.

## Assets

Generation spends provider credits, and no tool prices it in advance. Before
the first generation, state which slots, kinds, prompts and models you plan,
and get the user's go-ahead unless the request already authorized that scope.
Do not invent a dollar estimate. Reuse a prior authorization instead of asking
again. Importing an `input_file` and building a `lut` cost nothing. Report
actual spend with `get_cost_summary`.

Call `browse_native_game_assets {game_id}` before replacing or regenerating
art. It returns every bound asset with `usedBy`, prefabs with their instances,
scenes with the assets they use, the staged candidates under the game's
`assets/` folder, and `slot_requests`. A slot request is the template slot's
prompt and image preparation, or the prompt recorded with the asset now bound.
Use it to regenerate in the same style. Narrow the lists with `query` and
`kind`. `staleSiblings` lists `<slot>.frame.N` and `<slot>.tile.M` bindings that
still point at the slot's previous bytes. Rebind them with `bind_asset` ops
before publishing, or the sheet's animations keep drawing the old art.

`generate_game_asset {game_id, slot, kind, prompt?, input_file?, provider?,
model?}` generates or imports, prepares, installs, and binds an asset. `kind` is
`image`, `audio` (speech), `music`, `sfx`, `font`, `model` or `collider`.
`sfx` uses an explicit registered `node_type` and its `params`, or imports an
existing audio file. `font` imports a TrueType or OpenType `input_file` and has
no generation model. An `input_file` is an owned asset URI or current workspace
path. `reference_slot` generates an image from an installed slot's image, which
keeps a new asset in the locked style. `install: false` stages a 2D candidate
without binding it. For a slow model, pass `background: true`, await the
returned generation, then call `generate_game_asset` again with
`generation_id` and the same game, slot, kind, prompt, and preparation.

`install_native_game_asset {game_id, slot, binding, candidate_workspace_id?}`
installs a staged candidate and binds it to the draft. The staged bytes must
match `binding.digest`. To bind an earlier candidate, call
`browse_native_game_assets {game_id, digest, slot}` and pass the returned
`binding` and `draft_updated_at`. An unrecorded image or audio file gets a
binding derived from its bytes. An unrecorded collider must be restaged.

Image preparation supports alpha trim, target size and crop policy, pivot,
sampling, and mirror tiling. Choose at most one of these atlas or grade modes:

| Preparation | Result |
|---|---|
| `sheet: {cols, rows, baseline?}` | Slices a row-major sheet, trims each pose, and aligns the feet on one output row. Returns equal-sized atlas `frames` and bindings named `<slot>.frame.<index>`. `baseline` is a zero-based output foot row. |
| `tileset: {tileWidth?, tileHeight?, edges?, highlight?, shadow?}` | Builds 16 terrain variants with baked exposed-edge treatments. Returns `tiles` and `<slot>.tile.<mask>` bindings. Mask bits are top `1`, right `2`, bottom `4`, left `8`. |
| `lut: {size?, brightness?, contrast?, saturation?, lift?, gain?, gamma?}` | Creates an opaque packed `size² × size` color cube from numeric grade settings, without a generation model. Bind it to a `lut` render effect. |

Use returned atlas rectangles as animator frames or tile frames. Keep the
locked style string in every generated visual prompt. Review foot alignment,
terrain joins, lighting, and grade in viewed captures before accepting the art
pass.

## Audio

Install music in an audio slot, then use `update_scene {scene_id, set: {music:
{assetId, volume, fadeInTicks, fadeOutTicks, streaming}}}` in 2D or 3D.
`assetId` names the installed slot. `volume` ranges from 0 to 1 and each fade
ranges from 0 to 600 ticks. A scene transition overlaps the outgoing fade out
and incoming fade in.

For long tracks set `streaming: {loopStartSeconds, loopEndSeconds?}`. The
browser streams the asset through the music bus without decoding the whole
track. Loop start defaults to 0 seconds. Loop end must exceed loop start,
and both are bounded by 86400 seconds. Omit loop end to loop to the track's
end. Omit `streaming` for decoded music. Loading a snapshot positions music at
the saved logical tick within the loop. Browser audio needs a user gesture.

Use `set_audio {mixer}` for mixer buses and `audioSource` for triggered effects.
See `native-game-reference` § Audio mix and spatial audio for their fields.

## 3D authoring

Create with `dimension: "3d"` and optional `template: "exploration"`.
The document uses `schemaVersion: 3`, `engineVersion: "2"`, meters, Y up,
forward `-Z`, and quaternion rotations `[x, y, z, w]`. A game keeps its
dimension. Read the returned outline before editing. The 2D sandbox helpers and
sprite preparation retain their 2D contracts.

Keep controller, body, collider and interactions on a gameplay root. Put the
replaceable model on a visual child using `parentId`. Physics roots have unit
scale and one pose owner. `character3d` requires a kinematic body and a capsule.
Dynamic props use primitives or prepared convex hulls. Triangle meshes require
static bodies. Collision category and mask use 16 bits in 3D. Shared friction
and restitution belong in named `physicsMaterials` that colliders reference by
`physicsMaterial`. Each scene names one `activeCameraId`. The camera supports perspective or orthographic projection
and fixed or follow behavior.

`generate_game_asset {game_id, slot, kind: "model", input_file, preparation?}`
imports an owned GLB or glTF. Provider generation requires an explicit
registered `node_type` with its `params`. Preparation normalizes dependencies to
a closed GLB, records bounds and stable `node:<index>`/`clip:<index>`
selectors, and checks resource budgets. Import settings specify `scale`,
`forward` (`-z`, `+z`, `+x`, `-x`) and `origin` (`preserve`, `ground`,
`centerGround`). For glTF with separate files, pass `dependency_files` as a map
from declared buffer or image URI to an owned workspace path. Unresolved
dependencies fail preparation. `kind: "collider"` builds collision geometry
from a GLB or glTF, or accepts an already prepared collider JSON, and requires
`preparation.shape`: `convexHull` for a dynamic prop or `triangleMesh` for
static level geometry. Model and collider results are candidates. Review them,
then call `install_native_game_asset` with the returned binding and draft
timestamp. Reinstall after editing source model bytes. The model editor
(`nodetool-3d-scene`) edits model assets. Gameplay stays in the game document.

A `set_prefab` definition includes `rootId`, `entities`, `externalAssets` and
`externalScenes`. `instantiate_prefab` clones that subtree with a new
`instance_id` and remaps internal entity references. Each runtime instance owns
its script state, physics bodies and animation state. Bind prepared clips
through `animator3d.clips`. An idle/run/jump rig can replace the placeholder
visual without changing its root controller or collider.

3D script input adds analog `axes`, `look`, XYZ `entity.position`/`velocity`,
`grounded`, world entities and query observations. It preserves isolated JSON
state, seeded `random`, and previous-tick event delivery. Use `characterIntent`
for character motion, `setKinematicPose` for kinematic targets, `impulse` or
`setVelocity` for dynamic bodies, and `teleport` for explicit discontinuities.
For continuous acceleration, return `{kind: "addForce", force: {x, y, z}}`,
`{kind: "addTorque", torque: {x, y, z}}` or
`{kind: "addForceAtPoint", force: {x, y, z}, point: {x, y, z}}`.
The vectors and application point use world space. These commands act on the
issuing entity's active dynamic body and accumulate for one simulation tick.
Return them each tick to keep applying a load. An offset point also produces
torque. Static, kinematic and absent bodies reject them. 2D scripts do not
support them.
`setVisual` changes only a nonphysical visual. `spawn` accepts a prefab and XYZ
position, rotation and velocity. Shared `emit`, `hud`, `playAnimation`,
`despawn` and `sceneTransition` commands retain their meanings. Ray and shape
queries are bounded commands with a caller-supplied `queryId`. Results arrive
in the next tick. Scripts receive no Three.js or Rapier objects.

3D playtests accept run-length frames with `pressed`, `justPressed`, `axes`,
`look` and `ticks`. Assertions take `{entity_id, near: {x, y, z, tolerance}}`,
`{entity_id, region: {min, max}}` and `{entity_id, grounded}`, each with an
optional `at_tick`, plus the `event` and `no_script_errors` forms. Set
`restore_at_tick` with a `{replay_matches: true}` assertion to compare restored
continuation against the recorded route. `autoplay_native_game` reports 3D as
unsupported, so write the route yourself and assert the win. Capture the same
source, revision, seed and inputs to review actual WebGL2 frames and state
hashes. A failed tick invalidates the session. Reset or restore a snapshot from
before the failure.

`build_native_game` exports a self-contained directory for an immutable
revision. Serve it over static HTTP. Models, colliders, fonts, audio and pinned
runtime files are included. The first 3D release targets desktop web and
Electron.

## Platformers

New 2D games (schema 4) support side-view physics. Older documents need schema
2 or later.

1. Set scene `gravity {x, y}` in world units per second squared. Kinematic
   bodies fall at `body2d.gravityScale` times the gravity, which defaults to
   `1`. Give floating effects `gravityScale: 0`.
2. A body that strikes a solid loses the velocity that pushed into it. A resting
   body therefore keeps zero fall speed, and a script can add a jump to
   `entity.velocityY`.
3. Mark a tilemap `solid: true`, or a single tile `solid`, to make its tiles
   static colliders. Tilemap `category` and `mask` filter them. Faces shared by
   neighboring solid tiles never stop a body, so a body slides along a row of
   tiles without catching on the seams.
4. A `oneWay` collider or tile stops only a body that falls onto its top.
   A body passes through it from below and from the sides.
5. A static body with a velocity, from `patrol` or a script, is a moving solid.
   It carries the bodies that stand on it and pushes out bodies in its way.
6. A patrolling kinematic body turns when a wall blocks it. Set
   `turnAtLedges: true` on an x-axis patrol to also turn at the edge of its
   ground.
7. Frames omit tiles far outside the camera, so a large tilemap costs little to
   draw.

## Failures and validation

Runtime event and spawned-instance limits stop the session when exceeded.
A failed tick cannot be saved or resumed. Reset the session or load a snapshot
from before the failure, then reduce overlapping pairs or spawning.

Validation rejects unsupported component fields. Movement requires a kinematic
body, patrol requires a body, animation requires a sprite, and asset media kinds
must match their image or audio components. Resolve validation errors before
publishing. `native-game-reference` § Schema versions lists which fields each
2D schema accepts.

## Scope

The runtime supports separate 2D and 3D games. Mixed dimensions, multiplayer,
terrain streaming, navigation meshes, vehicles, ragdolls, retargeting and root
motion are outside this release. A glTF model is an asset, so use
`nodetool-3d-scene` to edit one. Existing external-engine source files can
remain in a workspace as files, but their scripts and scenes need reconstruction in
the built-in game document to become playable.
