---
name: film-language
description: "Design shots the way a director and cinematographer would before any model is chosen: start from what the moment must make the audience feel or notice, pick shot size, angle, lens, movement, composition, blocking and performance to serve it, then hand a model-independent shot spec to the storyboard, preset and prompting skills. Use when planning or critiquing shots for a film, scene, trailer, ad, music video or storyboard, or when a result looks technically fine but means nothing. Index of the film-* craft skills."
---

# Film language → shot specs

The `film-*` skills hold filmmaking judgment: why and when a technique is
used, not how a given model is prompted. They never name a model. They end
in a shot spec, the structured decision that execution skills turn into a
render.

Execution lives elsewhere and is not repeated here:

| Layer | Skill or tool |
|---|---|
| Board, shots, entities, render loop | `storyboard-core`, and the job skill on top of it (`short-film`, `product-commercial`, `ugc-video` and the rest) |
| Camera moves compiled per model family | `list_presets` with kind `camera`, stored in `camera.preset_ids` |
| Model wording | the `*-prompting` guide that `find_model` names as `prompting_skill` |
| A move staged in 3D first | `blockout-3d` |
| Pushes and drifts on stills and graphics | `frame-composition` |

## The order of decisions

1. **Intent.** One sentence: what the audience must feel, learn or notice by
   the end of the shot. "She realises the letter is from her brother" is an
   intent. "Cinematic" is not.
2. **Point of view.** Whose experience the shot belongs to: a character's, the
   audience's privileged view, or a detached observer's.
3. **Size and angle.** How close, and from what height. `film-shot-size-angle`.
4. **Lens and depth.** How space is drawn and what is sharp.
   `film-lenses-depth`.
5. **Composition.** Where the subject sits and what surrounds it.
   `film-composition`.
6. **Blocking.** Where people stand and move, and which side of the line the
   camera keeps. `film-blocking-coverage`.
7. **Performance.** What the actor physically does. `film-directing-actors`.
8. **Movement.** Whether the camera moves at all, and what the move reveals.
   `film-camera-movement`.
9. **Spec and hand-off.** Write the fields below, then run the job skill's loop.

Each choice must answer step 1. When two choices pull against each other,
the intent decides. A shot carries one intent: a shot that must both reveal
the room and land the reaction is two shots.

## Technique cards

Every technique in the `film-*` skills uses the same fields, so an agent can
compare options:

- **Purpose**: the narrative job.
- **Reads as**: what the viewer perceives on screen.
- **Parameters**: the values that change the result.
- **Use when / avoid when**: the decision rule.
- **Spec**: the model-independent hand-off: shot fields, preset id, blockout
  move.
- **Check**: what to look for in the render before accepting it.

## Where each decision lands

| Decision | Storyboard field | Notes |
|---|---|---|
| Shot size | `camera.framing` | Reaches stills and direct clips as "`<framing>` shot" |
| Angle | `camera.angle` | Stills and direct clips |
| Lens and depth | `camera.lens` | Write the focal length and the depth together: "85mm, shallow focus on her eyes" |
| Movement | `camera.preset_ids` or `camera.movement` | A camera preset's clause replaces `movement` in the clip prompt. Use a preset for a standard move. Write `movement` yourself when speed, end framing or focus target matter, and leave `preset_ids` empty |
| Rig texture | `camera.equipment` | handheld, tripod, steadicam, gimbal, dolly, crane, drone. A rig preset replaces it |
| Performance and blocking | `motion` | Physical events with counts. Clips only |
| What the frame contains | `action` | Subject, setting, composition, light motivation |
| Intent | `notes` | Never reaches a prompt. Keep the reason here so a later critique can test the render against it |

Stills ignore camera presets, so the still of a moving shot is the frame the
move starts on. Write `action` and `camera.framing` for that first frame.

Look presets (`list_presets` kind `look`) carry grade and film stock and
share the three-preset limit with camera presets.

## Writing the spec

- Concrete and visible. Name what the lens sees, not the feeling: "rain on
  the window behind him, his face lit only by the phone" rather than "lonely".
- One camera idea per shot. A push, a pan and a rack focus in five seconds
  reads as a demo reel.
- Describe the end state when a move matters: where the camera stops and
  what fills the frame then.
- Keep emotion words in `notes`. Models render adjectives as generic stock
  expressions. Behaviour renders as performance.

## Critique against intent

After a render, read `notes` and ask, in order:

1. Does the shot deliver the intent without the brief beside it?
2. Is the eye drawn to the right thing first?
3. Does the camera behave like a physical camera on the stated rig?
4. Does the performance read as behaviour rather than a pose?
5. Does it cut with its neighbours: screen direction, eyelines, size change?

Fix the earliest failing step. A wrong shot size is not repaired by a better
prompt for the actor.

## The set

| Skill | Answers |
|---|---|
| `film-story-structure` | What the conflict is, how the hook meets the character's normal state, which beats change something, where the turn falls and how long to hold it. Read it before shot design |
| `film-shot-size-angle` | How close, from what height, and what each choice says |
| `film-camera-movement` | Whether to move, which move, and what it must reveal |
| `film-lenses-depth` | Focal length, perspective, depth of field, focus pulls, lens character |
| `film-composition` | Placement, headroom, lead room, depth layers, balance, aspect ratio |
| `film-blocking-coverage` | Staging, the 180-degree line, eyelines, screen direction, coverage plans |
| `film-directing-actors` | Playable actions instead of emotions, beats, reactions, stillness |
