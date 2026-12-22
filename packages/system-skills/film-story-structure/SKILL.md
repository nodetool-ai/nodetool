---
name: film-story-structure
description: "Write or repair the story under a film before any image is made: find the conflict, choose a narrative form, tie the hook to the character's normal state, build beats that each change something, write the emotional turn, then break beats into shots that frame and hold the reaction. Use when turning an idea into a script, beat sheet or concept options for a scene, short film, ad, social video, documentary or brand film, on a storyboard or a canvas, or when a script or board looks good but feels flat, has no stakes, or reads as a list of events."
---

# Story structure → beats and shots

A flat film is usually a list of events with a mood. This skill finds what
resists, what changes, and where it turns, before anything is rendered. Good
stills hide a weak script, so the script is settled first.

It owns the story. Beat counts and timecodes for a format belong to its board
skill: `commercial-beat-sheet`, `explainer-storyboard`, `trailer-template`,
`music-video-treatment`. Shot craft is in `film-language`, performance in
`film-directing-actors`, tool calls in `storyboard-core`.

## Work in four passes

Each pass answers one question. Mixing them is how a script ends up with
lenses and no conflict.

| Pass | Decide | Leave out |
|---|---|---|
| 1. Concept | Conflict, change from start to end, narrative form | Beats, camera, images |
| 2. Beats | What happens, what it changes, where it turns | Lenses, shot counts, prompts |
| 3. Shots | How each beat is seen, heard and cut | New plot, changed turns |
| 4. Prompts | The shot in the words the model needs | Any new place, prop or action |

Scale the passes to the job. A 15-second ad can do passes 1 and 2 in one reply.
Start at the pass the user is already on: a finished script enters at pass 3.
When a later pass exposes a story problem, go back and fix it there.

## Pass 1: concept

Work from the user's prompt. Its material sets the film type, the tone, the base
pace and how the camera behaves. Do not lay a house style over it.

Write three lines:

- **Conflict**: who or what wants something, and what stands in the way. It
  can be inside a person, between people, or against time, material, nature or
  a machine.
- **Change**: what is different at the end, as a pair the viewer can see.
  "Alone in the room → no longer alone in the room."
- **Form**: the order in which the viewer learns it.

| Form | Use when |
|---|---|
| Linear | Pressure builds, and each step needs the one before it |
| Climax first | The peak raises a question, and its return has a new meaning |
| In medias res | The situation explains itself, or the runtime is very short |
| Parallel | Two worlds, forces or times say more side by side |

If the prompt holds no conflict, offer two or three that fit it and let the user
choose. If the user asked you to decide, choose one and say why.

Some pieces run on something else: a mood film on tension or contrast, a
product film on curiosity about how a thing works. That is a valid choice.
Name the engine and the change, and do not invent a villain. When a product or a
process is at the centre, run the same line without a person: starting state, a
concrete test, an effect the viewer can see. In a documentary, use only conflict
and quotes that the material contains.

## Pass 2: beats

A beat is one change, not one event. Write each as:

```text
BEAT 3 · THE DOOR
What happens: The door of the empty washer swings open. She is alone.
Changes:      control → doubt
Link:         BUT
Sound:        The hum stops before the door moves.
```

**Link test.** Join each beat to the one before it with THEREFORE or BUT. If only
AND THEN fits, the beat is decoration: cut it, merge it, or give it a cause.

**Opening.** Keep the hook the format asks for, and tie it to the **before**:
what the person is doing, and how they feel about it, while things are still
normal. There are two ways in:

- Start the hook inside the before, with the first disturbance already in it.
- Start the hook on a sharp moment of the conflict, then cut straight back to
  the before.

Keep the before short and specific. One action in one place can be enough. The
viewer measures every later change against it.

**Pressure.** The conflict has to force the person to act. They hesitate, hit a
limit, lose control for a moment, look for a way out, or change their approach on
purpose. If they only watch the problem, there is no reaction to film.

**Turn.** When a person carries the film, write the moment the feeling
changes, not only the two states around it:

1. They still act from the first feeling.
2. Something lands, and that behaviour stops working.
3. The break: a short, physical, visible interruption. A hand stops halfway.
4. New behaviour comes out of the break. Stay with them long enough to see it.

"She is calm, then scared" skips steps 2 and 3. One film needs one or two
turns of this weight, not one per beat.

## Pass 3: shots

Give each beat one to four shots. Let the camera follow the pressure:

| Part | Frame |
|---|---|
| Before | Wide or medium wide. Person, place and normal state in one look |
| Conflict | Size, angle or movement changes as the pressure grows. The cause (a detail, a sound, another person) and the action each read clearly |
| Reaction | Medium close-up to a loose close-up. The face and every change in it are visible, and shoulders, posture, light and some of the place stay in frame |

Then choose how the viewer meets the event. Let the moment decide the order:

| Order | Effect |
|---|---|
| Cause → action → reaction | Clear and energetic. The reaction gives it weight |
| Reaction → cause | The viewer asks what happened, then sees it |
| Cause → cut → result | The missing action is imagined |
| One held shot | The turn plays without a cut to hide it |
| Reaction starts the next beat | Momentum through a look, a match cut or a sound |

- Change size or angle between neighbouring shots unless the repeat has a
  purpose. Put that purpose in the shot's `notes`.
- Protect the turn. Frame it as a reaction and hold it until the change is
  complete. An extreme close-up loses the posture and the place, so keep it for
  a detail.
- Change the pace inside the film. Cut tighter, or move person and camera more,
  as the conflict tightens. Then stop for the reaction. A fast piece needs that
  hold too, so give the shot the `duration_seconds` for it.
- Let sound lead or trail the cut: a sound before its picture warns, a line
  held over a reaction gives it meaning. Silence before the turn is a cue.
- Write what the camera and microphone record. Feelings go in `notes`.

On a storyboard, write beats with `set_beats` and shots with `add_shot`. Every
shot needs `camera` and `motion`. For a held shot, write the stillness into
`motion`.

## Pass 4: prompts

Translate, do not improve. Copy place, props, wardrobe and light from the shot
with the same words: a "desk lamp" that becomes a "bedside lamp" is a different
room. Keep music out of clip prompts when a music track is added in the edit.

Start paid renders only when the user has asked for images and the story
checks below pass. If a check fails, say which one and offer the fix. The user
can choose to render anyway.

## Check the story

1. Can the conflict, or the named engine, be said in one sentence?
2. Does the hook lead into the conflict, and does the before make the starting
   state clear?
3. Does the pressure force the person to act, or do they only watch?
4. Does every beat change something, linked by THEREFORE or BUT?
5. Is the turn a visible physical moment? Is the face readable in a medium
   close-up to loose close-up, and is the shot long enough for the change?
6. Would the film lose something in plain chronological order? If not, use it.
7. Do neighbouring shots differ, or repeat on purpose?
8. Do script, references and stills agree on place, props, wardrobe and light?
   Look at the stills to answer this. Do not trust the prompt.

In a film without a person, ask 3 and 5 of the subject: is it put to a concrete
test, and is the effect visible for long enough?

Report only real problems, and quote the evidence: "Shot 2 says desk lamp, the
still shows a bedside lamp." If nothing fails, say so in one line. Do not
invent a weakness to look balanced, and do not praise your own options.

## On a canvas

- **One row per pass**, each below the last, in a titled frame. Use
  `ui_canvas_add_cards` for concepts and beats, and `ui_canvas_connect` from a
  choice to what follows from it.
- **Show one pass, then stop for the choice.** Lay out shots for the beats in
  question, not all of them. A wall of thirty cards is not reviewed.
- **Offer a choice as cards**: two or three real alternatives that differ in
  conflict or form, each with its main risk. Mark the one you would take.
- **Put a problem beside its item** with `ui_canvas_annotate`. No problem, no
  note.
- **Revise beside the original.** Add the new card next to the old one and
  connect them with a label that names the fix. Leave the old card in place.
- **Say the open state in the closing line**: "Beats ready. Shot 3 still
  contradicts the note on light."

## Worked example

Idea: *A woman does laundry at night. A washer opens by itself.*

**First draft.** She loads a washer. She waits. The door opens. Foam spills. The
room floods. Every link is AND THEN, and she only watches.

**Concept.** Conflict: she wants to finish and leave, and the machine will not
let her. Change: she controls the room → the room controls her. Form: linear,
because each attempt to regain control makes it worse.

**Beats**

| Beat | What happens | Changes | Link |
|---|---|---|---|
| 1 Routine | She folds in exact quarters while one washer runs. Behind her, the latch of an empty one clicks | — → control | |
| 2 The door | An empty washer swings open behind her | control → doubt | BUT |
| 3 The fix | She shuts it, hard, and goes back to folding | doubt → forced control | THEREFORE |
| 4 The turn | It opens again, and foam reaches her shoe | forced control → fear | BUT |
| 5 The exit | She leaves the laundry and backs to the street door. It is locked | fear → trapped | THEREFORE, BUT |

**The opening, beat 1.** The hook starts inside the before. The exact folding
shows who she is tonight, and the click is the first disturbance. The viewer
hears it before she does.

**The turn, beat 4.** She keeps folding, faster. The hum stops. Her hands stop
with the sleeve half folded. She does not turn around. She looks down at her
shoe, then lets go of the shirt.

**Shots for beat 4**

| Shot | `camera.framing` | `motion` | `notes` |
|---|---|---|---|
| 4a | close-up, hands | She folds two sleeves fast. On the third, her hands stop halfway | Sound leads: the hum cuts out before the hands stop |
| 4b | medium close-up | She holds still for three seconds, then looks down once | Held on purpose. This is the turn. Her shoulders and the row of washers stay in frame |
| 4c | low insert, floor | Foam slides around her shoe and keeps moving | Cause after reaction |

The reaction comes first, so the viewer waits with her to learn what she heard.
