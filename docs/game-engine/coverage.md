---
layout: page
title: "Game Engine Coverage"
permalink: /game-engine/coverage
description: "Map game document components and host surfaces to their source code and guides."
---

This page is for contributors. If you are making a game, start at the [Game Engine overview](/game-engine/). It maps each document component and host surface to its source and guide. A field present in a schema is not proof that every host renders or edits it.

![Diagram separating simulation state from renderer, audio, and particle presentation](/assets/game-engine/simulation-presentation.svg)

*Read support at the boundary where you will use it: editor, simulation, capture, or exported player.*

## Documents and components

| Source family | Features covered | Guide |
|---|---|---|
| [2D document](https://github.com/nodetool-ai/nodetool/blob/main/packages/protocol/src/game2d/index.ts) | Scenes, entry scene, assets, input actions, transform, template entities, metadata | [Scenes](/game-engine/scenes) |
| [2D components](https://github.com/nodetool-ai/nodetool/tree/main/packages/protocol/src/game2d/components) | Sprite, tilemap, camera2d, body2d, collider2d, animator, visualAnimation, light2d, audioSource | [2D graphics](/game-engine/graphics-2d), [physics](/game-engine/physics), [animation](/game-engine/animation), [audio](/game-engine/audio) |
| [3D document and components](https://github.com/nodetool-ai/nodetool/tree/main/packages/protocol/src/game3d) | Transform3d, primitive, model, body3d, collider3d, character3d, camera3d, light3d, animator3d, interactionActor, audioSource, particles, renderCulling, decal3d | [3D graphics](/game-engine/graphics-3d), [physics](/game-engine/physics), [input](/game-engine/input-cameras), [animation](/game-engine/animation) |
| [Entity metadata](https://github.com/nodetool-ai/nodetool/blob/main/packages/protocol/src/game-entity-metadata.ts) | Tags, JSON properties, runtime property commands | [Scenes](/game-engine/scenes), [scripts](/game-engine/scripts) |
| [Input bindings](https://github.com/nodetool-ai/nodetool/blob/main/packages/protocol/src/game-input.ts) | Actions, axes, look, keyboard layouts, mouse, gamepad, touch | [Input and cameras](/game-engine/input-cameras) |
| [Particle schema](https://github.com/nodetool-ai/nodetool/blob/main/packages/protocol/src/game-particles.ts) | Emission, ranges, shapes, curves, gradients, sub-emitters, 2D and 3D render choices | [Particles](/game-engine/particles) |
| [HUD](https://github.com/nodetool-ai/nodetool/blob/main/packages/protocol/src/game-ui.ts) and [screens](https://github.com/nodetool-ai/nodetool/blob/main/packages/protocol/src/game-screens.ts) | Widgets, layout, safe areas, focus. Screens, transitions, and generated settings are schema-only | [HUD and screens](/game-engine/hud-screens) |
| [Script parameters](https://github.com/nodetool-ai/nodetool/blob/main/packages/protocol/src/game-script-params.ts) and [events](https://github.com/nodetool-ai/nodetool/blob/main/packages/protocol/src/game-script-events.ts) | Typed tunables, references, payloads, entity/tag targeting | [Scripts](/game-engine/scripts) |
| [Saves](https://github.com/nodetool-ai/nodetool/blob/main/packages/protocol/src/game-saves.ts) | Progress/settings data, asynchronous loaded frames, bounded slots | [Saving player progress](/game-engine/saves-replay) |
| [Authoring metadata](https://github.com/nodetool-ai/nodetool/blob/main/packages/protocol/src/game-authoring.ts) | Retained programs, parameters, prefabs, overrides, suppression, detachment | [Construction](/game-engine/construction) |

## Consumers and delivery

| Implementation | What to inspect |
|---|---|
| [Runtime](https://github.com/nodetool-ai/nodetool/tree/main/packages/game-runtime/src) | Validation, document operations, fixed-step systems, physics, script execution, snapshots, restore |
| [2D renderer](https://github.com/nodetool-ai/nodetool/tree/main/packages/game-renderer/src) | Canvas2D/WebGPU drawing, backgrounds, lighting, effect chain, fonts, UI, audio, standalone players |
| [3D renderer](https://github.com/nodetool-ai/nodetool/tree/main/packages/game-renderer/src/renderer3d) | Model preparation and instances, scalar materials, animation, sky, shadows, height fog, projected image decals, post-processing, culling, editor passes |
| [Particle consumers](https://github.com/nodetool-ai/nodetool/tree/main/packages/game-renderer/src/particles) | Seeded presentation simulation, dimension-specific rendering, and isolated inspector previews |
| [Particle inspector](https://github.com/nodetool-ai/nodetool/blob/main/web/src/components/game/inspector/editors/ParticleEditor.tsx) and [presets](https://github.com/nodetool-ai/nodetool/blob/main/packages/protocol/src/game-particle-presets.ts) | Emitter controls, lifetime curves and gradients, deterministic preview, and Fire, Smoke, Sparks, Dust, Magic, Rain, Snow, and Explosion recipes |
| [Editor](https://github.com/nodetool-ai/nodetool/tree/main/web/src/components/game) | Scene tree, selection/gizmos, inspector, asset browser, scripting, Console, Profiler, retained construction |
| [Game tools](https://github.com/nodetool-ai/nodetool/blob/main/packages/system-skills/native-game/SKILL.md) | Agent creation, preparation, editing, playtesting, capture, and build |
| [CLI](https://github.com/nodetool-ai/nodetool/blob/main/packages/cli-game/src/commands/game.ts) | Validate, simulate, benchmark, capture, build, and smoke commands |
| [Native C++ runtime](https://github.com/nodetool-ai/nodetool/tree/main/native/game) | `native-cpp-1` schema (`packages/protocol/src/native-game.ts`), C++20/EnTT/Jolt/Luau simulation, QRhi player, `game-editor`, `game-server`, WASM, and `nodetool game native` |

## Schema versions

New browser-engine 2D games use schema 4 with engine version `3`. Legacy schemas 1 and 2 use engine `1`. Schema 2 introduces the expanded presentation features. Schema 4 adds entity metadata and script parameters. Reserved browser-engine 2D schema 5 with engine `4` is rejected as unavailable by the browser runtime. Browser-engine 3D uses schema 3 with engine `2`.

Separately, the [Native C++ Engine](/game-engine/native) uses `engine: "native-cpp-1"` with schema version `4` for 3D and schema version `5` for 2D. The source links above follow main.

Limitations that affect game makers are listed once in [Current limitations](/game-engine/#current-limitations).
