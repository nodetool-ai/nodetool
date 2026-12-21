# Filmmaking knowledge skills

A model-independent filmmaking knowledge layer for NodeTool's in-product
agents, shipped as system skills. It gives an agent the vocabulary and
judgment of a director, cinematographer, editor and sound designer, and ends
every decision in a structured spec that the existing execution skills render.

The first slice (cinematography and directing) ships with this plan. The
skills and their routing are summarised in
[packages/system-skills/README.md § Filmmaking craft](https://github.com/nodetool-ai/nodetool/blob/main/packages/system-skills/README.md#filmmaking-craft).

## Layers

| Layer | What it holds | Where it lives |
|---|---|---|
| Creative intent | What a moment must make the audience feel or notice | The brief, the shot's `notes` |
| Film knowledge | Concepts, decision rules, technique cards, critique checklists | `film-*` skills (this plan) |
| Structured spec | Shot fields, preset ids, blockout moves, timeline ops | Storyboard shots, `list_presets` catalog, `blockout-3d`, `timeline-edit-ops` |
| Execution | Model wording, render loop, assembly | `storyboard-core`, job skills, `*-prompting` guides via `find_model` |

The knowledge layer never names a model or provider. A cinematography decision
is the same whether the shot is rendered by a video model, a local diffusion
model, or the 3D engine. The translation happens in two places that already
exist: camera and look presets compile per model family
(`packages/presets/catalog/`), and each model line's prompting guide decides
the wording of free-text fields.

## Skill format adapted to NodeTool

The proposed tree (`skills/filmmaking/<domain>/<topic>`) does not fit the
loader as drawn:

- Skill names are flat slugs. A directory per skill under
  `packages/system-skills/` is the only layout the loader reads.
- `load_skill` returns the whole `SKILL.md`. Sections do not save context, and
  no file beside `SKILL.md` ships. Progressive disclosure therefore means many
  small skills that link to each other by name, not one skill with references.
- Non-featured skills are found with `list_skills({query})`, matched word by
  word against name and description. Descriptions must carry the terms an agent
  searches with ("dolly", "close-up", "180-degree").

So each domain topic becomes one `film-<topic>` skill of 5 to 10 KB, the hub
`film-language` indexes the set, and the always-on catalog line names the hub.
No `film-*` skill is featured. Topics from the proposed tree that are small are
folded into a neighbour rather than given a skill of their own.

### Technique card

The "dolly push-in" example becomes the card every technique uses:

- **Purpose**: the narrative job.
- **Reads as**: what the viewer perceives.
- **Parameters**: values that change the result.
- **Use when / avoid when**: the decision rule.
- **Spec**: the model-independent hand-off: storyboard field values, a preset
  id, a blockout move. This replaces the proposal's "AI generation
  instruction", which would have been model wording inside the knowledge layer.
- **Check**: what to look for in the render.

## Map against existing skills

| Proposed area | Existing coverage | Plan |
|---|---|---|
| Cinematography | `blockout-3d` framing numbers, camera presets, a short vocabulary list in `veo-3-prompting` | **Slice 1.** `film-shot-size-angle`, `film-camera-movement`, `film-lenses-depth`, `film-composition`. Exposure folds into lighting. Visual continuity folds into `film-blocking-coverage` |
| Directing | Blocking notes in `short-film` § Shot pattern | **Slice 1.** `film-directing-actors`, `film-blocking-coverage`, hub `film-language` |
| Lighting | Look presets `look.rembrandt-key`, `look.tungsten-practicals`, `look.hard-noon`, `look.moonlit-blue` | Slice 2: `film-lighting` (quality, direction, key/fill/back, motivated light, practicals, high- and low-key, chiaroscuro, silhouettes, colour temperature, continuity). One skill, split later if it passes 10 KB |
| Color and film aesthetics | `color-motion` (palette, grade chain on the timeline), look presets for stocks and eras | Slice 2: `film-color-story` (colour as meaning across a piece, contrast schemes, emulation choices). Links to `color-motion` for execution, and to deterministic grain, halation and LUT nodes rather than generating them |
| Story and screenwriting | `short-film` screenplay object, `trailer-template`, `commercial-beat-sheet`, `explainer-storyboard`, `ad-story-loops`, script tools | Slice 3: `film-story-structure` (written), `film-scene-construction`, `film-dialogue-subtext`, `film-short-form-story`. The board skills keep their beat shapes and link here for why |
| Previsualization | `storyboard-core`, `blockout-3d`, the board itself as shot list | No new skill. Coverage planning lives in `film-blocking-coverage` |
| Production design | Entities (character, location, prop, style) in `storyboard-core` | Slice 3: `film-production-design` (world rules, period, palette, materials, costume as character, environmental storytelling), ending in entity specs |
| Animation | `motion-principles` (timing and easing for motion graphics) | Slice 4: `film-character-motion` (weight, body mechanics, acting beats for animated or generated characters). Links to `motion-principles` for numbers, not repeated |
| Editing | `beat-sync-editing` (grid, cut on phrases, hiding the seam, ramps), `timeline-edit-ops` (transitions), `video-audio-continuity` | Slice 2: `film-editing` (continuity cutting, match cuts, J- and L-cuts, cross-cutting, montage, reaction timing, pacing by scene type). Must link to `beat-sync-editing` for music-driven cuts; the X5 audit finding on duplicated motion tables applies |
| Sound | `video-audio-continuity`, `elevenlabs-audio-prompting`, `stable-audio-prompting` | Slice 2: `film-sound-design` (diegetic and non-diegetic, room tone, ambience, Foley, sound bridges, silence, motifs, dynamic contrast). Scoring folds in until it needs its own skill |
| VFX and compositing | `nodetool-video-post` | Slice 4, only if a gap shows: practical versus composite decisions, plate thinking |
| Formats | Job skills: `short-film`, `product-commercial`, `ugc-video`, `music-video-treatment`, `script-video`, `motion-ad`, `trailer-template` | Gaps only: documentary, vertical drama. Each as a job skill on `storyboard-core`, not a `film-*` skill |
| AI generation | `*-prompting` guides, presets, entities and locks in `storyboard-core` | No new skill. This is the execution layer |
| Quality control | Repairs in `nodetool-video-post` | Each `film-*` skill ends with a check list, and `film-language` § Critique against intent orders them. A separate review skill only if those prove insufficient |
| Genre conventions | Genre input on `direct_storyboard` | Slice 3: `film-genre` (expectations, visual and sonic signatures, how to subvert them) |

## Sources and licensing

The skills are original writing. They state widely shared craft knowledge in
NodeTool's own words, organised around NodeTool's fields. Facts and
terminology are not owned by any source. Expression, examples and structure
are, so no source text, table or example is reproduced, and no source is
scraped in bulk or redistributed.

Each slice is written by reading a small set of sources per topic, checking a
claim against at least two independent ones, and writing the decision rule and
examples fresh. Sources are recorded here, not in the skills, so the skills do
not pay tokens for citations.

### Licence tiers

| Tier | Meaning | Examples (checked 2026-12-05) |
|---|---|---|
| Reference only | All rights reserved, or terms limit use to education. Read to verify concepts; never quote, paraphrase closely, or ingest | Columbia Film Language Glossary (© Trustees of Columbia University, "other uses are not authorized"), StudioBinder, MasterClass, No Film School, American Cinematographer, screenplay libraries, ShotDeck, FilmGrab |
| Open, non-commercial | Creative Commons NC licences. Do not adapt into shipped text, because NodeTool is used commercially. Read as reference only | *Moving Pictures: An Introduction to Cinema* (CC BY-NC-SA), *Exploring Movie Construction and Production*, John Reich (CC BY-NC-SA) |
| Open, adaptable | Permissive licences (CC BY, MIT, public domain). May be adapted with attribution, recorded in the README credit section and a licence file, as with `LICENSE-iart-motion-design-skills` | Checked per source before use. None used in slice 1 |
| Vendor documentation | Model and tool docs (Runway, Veo, Kling and others). Belongs in the `*-prompting` guides, not in the knowledge layer | As in the existing prompting guides |

Fountain is a plain-text screenplay format whose site carries no licence
statement for the syntax. Before an agent emits Fountain, confirm the
syntax's terms with its maintainers.

### Source priorities per slice

| Slice | Topics | Sources to verify against |
|---|---|---|
| 1 (shipped) | Shot size and angle, movement, lenses and depth, composition, blocking and coverage, directing actors | Columbia glossary and Yale Film Analysis for terminology; StudioBinder and Wolfcrow for decision rules; Cambridge in Colour for optics; Judith Weston's published work for playable actions |
| 2 | Lighting, colour story, editing, sound design | Wandering DP and Aputure for lighting setups; Frame.io Insider and Art of the Cut for editing; FilmSound.org for sound terminology |
| 3 | Story structure, scenes, dialogue, short-form story, production design, genre | Scriptnotes, Go Into The Story, Pixar in a Box, Screen Australia's story documents, BFI for genre |
| 4 | Character motion, VFX decisions, documentary and vertical drama job skills | Animation Mentor, Blender Manual, fxguide |

## Evaluation

A slice is done when an agent, given only the skills, produces better shot
specs on fixed tasks than without them. Tasks for slice 1:

1. A two-person dialogue scene with a reveal: does the plan establish
   geography, keep the 180-degree line, and tighten at the turn?
2. "Make her look sad" in a close-up: does `motion` contain behaviour, not the
   word?
3. A product shot that should feel premium: does the spec choose lens, angle
   and movement from intent, with a reason in `notes`?
4. A generated push-in that came back as a digital zoom: does the critique name
   the failure and the fix (preset versus free text, or a blockout reference)?

These can become JTBD cases once the set covers a full scene. Until then, the
tasks are run by hand and the specs reviewed.
