# System skills

The instruction documents NodeTool ships. A user skill is a row somebody wrote
and can rewrite; a system skill is a `SKILL.md` in the build — same shape in the
prompt, immutable, and present on every install with no seeding migration to
drift. Loader and discovery rules live in
`packages/agents/src/system-skills.ts`.

One directory per skill, holding a `SKILL.md` whose frontmatter `name` matches
the directory. Nothing imports these files, so this is not a workspace:
`stageSystemSkills` in `scripts/bundle-backend.mjs` copies every directory here
into `_skills/` beside the bundled `server.mjs`, and
`scripts/verify-backend-bundle.mjs` fails a build that misses one. A new
directory ships with no other change.

`SKILL.md` is the whole skill. Only that file is staged and only that file is
read, so material that would have been a `references/` file goes in a `##`
section of the body, which `load_skill` returns in one piece.

A skill the repository's own coding agent also wants is symlinked, not copied:
`.claude/skills/<name>` points here. `npm run check:agents-docs` fails on a
second copy, a broken link, a frontmatter name that disagrees with its
directory, and a file beside `SKILL.md` — the last two are mistakes the loader
would otherwise absorb in silence, leaving the skill out of the catalog with no
error anywhere.

## What the prompt carries

Every turn carries a catalog of the user's own skills and of the shipped
skills whose frontmatter says `featured: true`. The catalog prints no count.
When other shipped skills exist, it ends with a fixed line that lists their
kinds, and they are found with `list_skills({query})`, which matches a query
word by word. The
catalog is rendered by `formatSkillCatalogForPrompt` in
`packages/agents/src/skill-prompt.ts`. Feature the entry point of each
surface. Of the motion skills, only `motion-graphics`, `caption-titles` and
`video-audio-continuity` are featured: `motion-graphics` loads the craft skills
it needs, so their catalog lines would buy no routing. The model guides are
reached through `find_model`, and the brief shapes, `api-*` references and
`native-game-reference` and `native-game-performance` through the skills and
prompt lines that point at them.

## The object-model references

One `api-*` skill for each area of the `nodetool` object model that code
actions call. The prompt lists each namespace as a line of signatures and
names its skill; the skill holds every option, return shape and example.
`NAMESPACE_DOCS` in `packages/agents/src/codeact/nodetool-api.ts` maps a
namespace to its skill.

| Skill | Namespaces |
| :--- | :--- |
| `api-workflows` | `workflows`, `jobs`, `nodes` |
| `api-models` | `models` |
| `api-media` | `media`, `generations` |
| `api-assets` | `assets`, `documents` |
| `api-web` | `web` |
| `api-memory` | `memory`, `shared`, `threads` |
| `api-agents` | `agents` |
| `api-settings` | `settings`, `secrets` |
| `api-collections` | `collections` |
| `api-apps` | `apps` |
| `api-timelines` | `timelines` |
| `api-sketches` | `sketches` |
| `api-scripts` | `scripts` |
| `api-storyboards` | `storyboards` |
| `api-games` | `games` |
| `nodetool-troubleshooter` | `runs` |

## The surfaces

One skill per NodeTool document kind, for the agent inside the product and the
one working on this repository alike.

| Skill | Surface |
| :--- | :--- |
| `nodetool-workflow-builder` | Workflow graphs, and the routing table for when a graph is the wrong document |
| `nodetool-app-builder` | Mini apps: operations, widgets, bindings, variables, resources |
| `nodetool-sketch` | Sketches (image documents): layers, blend modes, placed images, briefs, versions |
| `nodetool-3d-scene` | glTF models: objects, transforms, lights, materials, headless Blender renders |
| `blockout-3d` | A shot staged in 3D: a grey set, a free camera and camera moves on a timeline 3D clip, clay review frames, the reference video |
| `nodetool-js-scripting` | The QuickJS sandbox: Code node bodies, JS script documents, packs, calling nodes from code |
| `nodetool-video-post` | Repairs on delivered footage, and the candidate review protocol they return |
| `nodetool-rag-indexing` | Ingestion, vector collections, retrieval, the RAG loop |
| `nodetool-browser-agent` | Browser automation agents: navigation, extraction, forms |
| `nodetool-custom-node-developer` | New TypeScript node types and node packages |
| `nodetool-model-provider-config` | Providers, credentials, local models, model selection |
| `nodetool-api-reference` | REST, tRPC, MsgPack WebSocket, MCP, the OpenAI-compatible chat API |
| `nodetool-chat-cli` | Chat CLI sessions, provider selection, Global Chat |
| `nodetool-deployment` | Servers and workers: Docker, SSH, Runpod, cloud |
| `nodetool-troubleshooter` | A failing run, routed to the surface it belongs to, and stuck generations |
| `nodetool-skill-author` | Writing a user skill row or a shipped one |
| `storyboard-core` | Storyboards, entity casting, rendering, timeline assembly — the contract the job and board skills quote |
| `native-game` | Built-in games, generated asset installation, and playtests |
| `native-game-reference` | The game document in detail: schema versions, scripts, visuals, physics, audio, input, HUD |
| `native-game-performance` | Frame and tick targets, budgets per game type, cost rules, and the bench, capture and perf loop |
| `game-direction` | Game feel, teaching beats, layered art, and completion evidence |

The job skills that sit on `storyboard-core`, each one a brief shape rather
than a tool contract: `ugc-video`, `product-commercial`, `script-video`,
`short-film`, `video-clone`, `launch-kit`, `video-workflow`, `motion-ad`.
`motion-ad` is the one that renders nothing by default: its board holds the
real product images as stills and its motion is built on the timeline. Each
job skill pairs with a board skill for structure: `ugc-video` and
`product-commercial` with `commercial-beat-sheet`, `script-video` with
`explainer-storyboard`, `short-film` with `trailer-template`.

Two skills sit across the ad and marketing boards. `ad-story-loops` plans the
loop map, which questions a piece opens and where each pays off, before a
board skill fills its beats, and stores it in the board brief and each shot's
`notes`. `ad-creative-testing` copies a finished cut into matched variants that
differ in one storytelling choice, writes the test plan the user runs on their
ad platform, and reads the results back.

## The craft and the model lines

| Skill | Answers |
| :--- | :--- |
| `motion-graphics` | The build loop, choosing between the code pack and edit ops, and the review pass |
| `timeline-edit-ops` | The `edit_timeline` op contract: roles, presets, transitions, groups, masks, mattes, effects, validate and preview |
| `motion-curves` | Custom animations — curves by hand, or a JS body baked in the sandbox |
| `motion-principles` | Durations, easing, stagger, weight, anticipation — the numbers before the call |
| `motion-direction` | The motion language a whole piece obeys, and the audit against it |
| `frame-composition` | Grids, focal placement, safe areas, depth and parallax, camera moves |
| `beat-sync-editing` | The beat grid, cut types, pacing arc, speed ramps |
| `color-motion` | Palettes, gradient fills, the grade chain, which colour channels move |
| `logo-reveal` | Stings: draw-on, wipe, build, wordmark, sound-logo sync |
| `motion-background` | Ambient beds that loop and stay behind |
| `caption-titles` | What on-screen text says and when it appears |
| `video-audio-continuity` | Sound across a multi-scene cut — one clip carrying every scene, or a track of your own |
| `explainer-storyboard`, `commercial-beat-sheet`, `launch-commercial`, `music-video-treatment` | Board shapes for four brief types |
| `trailer-template` | Trailers and teasers: eight audio-first beats on a runtime-scaled grid, event/reception pairs, the drop at ~65%, one unbroken music bed |
| `nano-banana-pro-prompting` | Nano Banana Pro: the art-director brief, and lock/change/amount/constraints for edits |
| `gpt-image-2-prompting` | GPT Image 2: five slots, change-versus-preserve edits, labelled multi-image compositing |
| `flux-2-klein-prompting` | FLUX.2 [klein]: the subject-first hierarchy, guidance and step choices, the seed-locked loop |
| `seedance-2-prompting` | Seedance 2: subject and motion first, quoted dialogue, the sound brief, cuts in one take |
| `veo-3-prompting` | Veo 3: the five-element structure, cinematography vocabulary, duration and audio economics |
| `minimax-h3-prompting` | MiniMax H3: which endpoint, a job per reference, timed shot lists, native audio direction |
| `wan-2-6-prompting` | Wan 2.6: text-to-video and image-to-video, and the prompt shape each one wants |
| `kling-video-prompting` | Kling 2.5-turbo and later: the shot list, tagged elements, the labelled dialogue format |
| `hailuo-prompting` | MiniMax Hailuo: beats in order, the Director bracket commands, no negative prompt |
| `seedream-prompting` | Seedream 4 and 5: the six-layer brief, quoted copy, pinning what an edit must not change |
| `qwen-image-prompting` | Qwen-Image: typography — exact copy, relative layout, non-Latin scripts, expansion off |
| `elevenlabs-audio-prompting` | ElevenLabs: audio tags and stability, the dialogue list, sound-effect briefs, composition plans |
| `stable-audio-prompting` | Stable Audio: genre/instruments/mood/BPM, the TrackType tags, which dials the distilled checkpoints ignore |

The `*-prompting` skills are the model-line guides. None is featured, so the
catalog does not list them. `find_model` attaches `prompting_skill` to a
matching route so the guide surfaces at the step before the prompt is written,
and each description names the model ids across every provider that serves the
line, so `list_skills` finds the guide by model id. The table behind
`prompting_skill` is `MODEL_PROMPTING_SKILLS` in
`packages/agents/src/model-prompting-skills.ts`, and
`packages/agents/tests/model-prompting-skills.test.ts` checks it against the
skills on disk, the model ids the shipped provider manifests actually name, and
the capability registry. A new line means a directory here plus a row there.

`motion-graphics` carries the mechanics and the other motion skills carry the
craft. A skill quotes calls rather than teaching them, and a renamed tool leaves
it teaching a spelling no model can use, so
`packages/agents/tests/shipped-skill-names.test.ts` reads every snake_case call
out of every skill in this directory and checks it against the registry. A new
directory is covered with no entry to add.

It checks at two strengths. The motion skills its `SKILL_NAMES` lists are
matched exactly against the capability specs and `edit_timeline`'s op list, and
`motion-graphics` together with `timeline-edit-ops` has to name every shipped
preset and stagger unit. Every other skill is matched against the vocabulary
the registry declares in structured form: tool names, schema keys and enums,
the op lists that `edit_sketch`, `edit_model3d` and `edit_storyboard` write
into their `ops` fields, and the WebSocket commands. Free prose in a spec does
not count, so a stale name that a spec merely mentions still fails. A call that is neither is exempted by name in
`NOT_A_BACKEND_CALL`, with the reason it is not a rename waiting to happen.

## Filmmaking craft

The `film-*` skills hold filmmaking judgment that no model line owns: why and
when a technique is used. They never name a model or a provider. Each ends in a
shot spec written to the storyboard's `camera`, `action`, `motion` and `notes`
fields, with a camera preset id or a blockout move where one exists, and the
execution skills above turn that spec into a render. A technique is written as
a card: purpose, how it reads, parameters, when to use and avoid it, the spec,
and the check on the render. The plan for the rest of the set, its sources and
their licences is in
[docs/plans/filmmaking-knowledge-skills.md](../../docs/plans/filmmaking-knowledge-skills.md).

| Skill | Answers |
| :--- | :--- |
| `film-language` | The order of shot decisions, where each lands on a shot, critique against intent, and the index of the set |
| `film-story-structure` | Conflict, narrative form, the hook and the character's normal state, beats that change something, the emotional turn, and shots that frame and hold the reaction |
| `film-shot-size-angle` | Shot sizes, relationship shots and angles, and what each says |
| `film-camera-movement` | Whether to move, which move, and the preset, free-text or blockout path for it |
| `film-lenses-depth` | Focal length, perspective, depth of field, focus pulls, lens character |
| `film-composition` | Placement, headroom, lead room, balance, depth planes, aspect ratio |
| `film-blocking-coverage` | Staging, the 180-degree line, eyelines, screen direction, coverage plans, continuity |
| `film-directing-actors` | Playable behaviour instead of emotions, beats, reactions, stillness, performance review |

None is featured. The catalog's closing line names `film-language`, and
`short-film` points at it.

## How the set routes

One job crosses the whole set in a fixed order, and each skill hands off at
the same seams:

1. **Brief → board.** A board skill (`commercial-beat-sheet`,
   `launch-commercial`, `explainer-storyboard`, `music-video-treatment`,
   `trailer-template`) resolves entities, writes the beats and stores them
   with `create_storyboard` / `edit_storyboard`. A job skill on
   `storyboard-core` decides what the picture looks like over the same board,
   and the two compose: structure from one, look from the other. The storyboard and entity call
   shapes — return fields, all fifteen `edit_storyboard` ops, every key
   `set_board` accepts, which fields and entities each shot's prompt receives —
   live once, in `storyboard-core` § Tool contract. The job skills and the five
   board skills point there, and `commercial-beat-sheet` § Tool contract is only
   a pointer.
2. **Board → model.** Before the shot text is written, `find_model` picks the
   image and video lines, `set_board {image_model, video_model}` makes them the
   render defaults, and the `prompting_skill` on each result names the
   `*-prompting` guide that decides how `action` and `motion` are worded.
3. **Sound, before the first render.** `video-audio-continuity` decides whether
   a multi-scene piece is one native-audio generation or separate clips under
   a track of your own; the audio guides (`elevenlabs-audio-prompting`,
   `stable-audio-prompting`) write that track.
4. **Render → cut.** `assemble_storyboard_timeline` turns the board into the
   document `motion-graphics` edits; `beat-sync-editing` sits the cuts on the
   bed, `caption-titles` adds every word on screen (never a render prompt),
   `logo-reveal` the mark, `color-motion` the grade, `motion-direction` the one
   motion language, and the rest of the craft skills the numbers.

Every skill states where the rest of the set picks up along that path. A craft
skill opens by pointing back at `motion-graphics` for the op contract and
sideways at the neighbours that decide its numbers; a board skill points
forward at the motion skills at the step where a board becomes a cut, so an
agent asked to animate a finished board loads the craft file instead of
improvising against the op list.

## Credit

The craft skills beside `motion-graphics` are adapted from
[iart-ai/motion-design-skills](https://github.com/iart-ai/motion-design-skills)
(MIT, commit `3c129f7`), rewritten against NodeTool's timeline: its animation
roles and preset catalog, its easing grammar, the animatable channels and how
they fold, and the validate-and-preview loop that closes each one. Upstream's
After Effects and Remotion skills have no counterpart — `motion-graphics` holds
the tool contract and `motion-curves` the sandbox bake, which is what those two
answer for this engine. The licence is kept at
`LICENSE-iart-motion-design-skills`.
