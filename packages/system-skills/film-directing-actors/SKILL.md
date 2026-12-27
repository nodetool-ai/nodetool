---
name: film-directing-actors
description: "Direct performance for generated characters: translate an emotion into playable actions and observable behaviour, objectives and obstacles, subtext, beats and turns, reactions, stillness, timing and counts, and physical tells. Use when writing what a character does in a storyboard shot's motion field, when a generated performance looks posed, over-acted, blank or generic, or when reviewing whether a scene's acting is believable."
---

# Directing actors

A model asked for "sad" returns a stock sad face. An actor asked for "sad"
does the same. Directors avoid naming the result and instead give something
the actor can **do**. The same works for generation: describe behaviour the
camera can see, and the emotion is inferred by the viewer, which is where it
belongs.

This skill writes the shot's `motion` field and the performance part of
`action`. The emotional result goes in `notes` so a review can test the
render against it, as `film-language` describes.

## Result versus playable action

| Result (avoid) | Playable behaviour (write) |
|---|---|
| She is sad | She avoids his eyes, holds her breath before answering, grips the mug tighter |
| He is angry | He sets the glass down too carefully, speaks without looking up, his jaw sets once |
| She is nervous | She smooths the same crease in her skirt twice, laughs a beat too early |
| He is in love | He watches her while she talks to someone else and looks away when she turns |
| She is scared | She stops moving, her eyes go to the door, she lowers her voice |
| He is happy | He hums under his breath, takes the stairs two at a time |

Each line on the right is specific, visible, and has a count or an order. That
is what makes it renderable.

## The actor's tools

### Objective
What the character wants from the other person in this moment, as a verb
aimed at them: to reassure, to provoke, to get the truth out of, to make
them leave. The objective decides how every line is played.

### Obstacle
What stops them getting it: the other person, their own fear, a rule, a
witness in the room. Performance is the visible struggle between objective
and obstacle. A character with no obstacle has nothing to play.

### Action verbs
Transitive verbs give a playable intent per line: beg, tease, warn, dismiss,
test, seduce, punish, comfort. Choose one per beat. For generation, translate
the verb into behaviour: "dismiss" becomes "turns back to the sink while he is
still talking".

### Subtext
What the character means but does not say. The words say "I'm fine", the
behaviour says otherwise. Write the line in `dialogue` and the contradiction
in `motion`: "she says she's fine while folding the same towel again".

### Beats and turns
A beat is a unit of one intention. When the intention changes, the beat turns,
and the turn should be visible: a pause, a change of posture, a look. Mark the
turn in each shot that contains one. A clip of five to eight seconds holds one
beat, or one turn between two.

## Behaviour that reads on camera

- **Eyes**: where the character looks, when they look away, how long they
  hold. Eye direction is the strongest cue in a close-up.
- **Breath**: a held breath, a sharp inhale before speaking, a long exhale
  after a door closes.
- **Hands and objects**: gripping, fidgeting, setting down, reaching and
  stopping. Give characters something to handle; it externalises thought.
- **Posture and weight**: leaning in, pulling back, shoulders dropping,
  weight shifting toward the exit.
- **Timing**: hesitation before an answer, an interruption, a reaction that
  arrives late.
- **Stillness**: the strongest choice in a close-up is often no movement. "She
  does not move for three seconds, then blinks once." Generation fills empty
  time with motion; ask for stillness explicitly.

## Writing the motion field

1. Start with the physical action, in order, with counts: "he looks up once,
   holds her gaze, then looks down at the letter".
2. Add one specific detail that carries the subtext: "his thumb rubs the edge
   of the envelope".
3. Add the end state: "ends looking at the door".
4. Keep it to one beat or one turn per shot.
5. Keep emotion words out. If an adjective slips in, replace it with what the
   body does.
6. Name the character by plain name so their entity applies, per
   `storyboard-core`.

Example, for a shot whose intent is "she realises he lied":

- `action`: "close-up of Mara at the kitchen table, his phone face-up beside
  her coffee"
- `motion`: "she reads the screen, stops breathing for a moment, then turns
  the phone face-down without looking at him; her hand stays on it"
- `notes`: "intent: she realises he lied and decides not to say so yet"

## Reactions

A scene is often told through the listener. For each key line, plan who
reacts and how, and give the reaction its own shot or its own time inside the
shot. A reaction is a beat too: something lands, the character takes it, and
something changes in their behaviour.

At the turn of the scene, write the change itself in steps: what the eyes,
breath and mouth do before it lands, what stops, and what they do after. The
start and end expressions alone give the model a jump between two faces.

## Scale of performance

Performance size matches shot size. A wide can carry a large gesture; a
close-up needs almost none, because the camera magnifies everything. When a
generated close-up looks over-acted, cut the gesture count and ask for
smaller movements of the eyes and mouth. When a wide looks dead, give the body
something to do with the space.

## Generation limits to plan around

- Models drift toward generic expressions: open-mouth surprise, a single
  tear, a broad smile. Specific behaviour counters this.
- Lip sync and dialogue performance need a model and render mode that
  support them. `short-film` § Direct mode earns its place here covers when to use direct
  rendering, and the model's prompting guide covers dialogue formatting.
- Long clips lose the thread of intention. Split performance into one beat
  per shot.
- Hands and object handling are failure-prone. Keep object business simple
  and visible, and check finger counts and grip.

## Performance review

Watch the render against the shot's `notes` and ask:

1. Without dialogue or music, can you tell what the character wants?
2. Is there one moment where something lands and changes?
3. Is the behaviour specific to this person and situation, or a stock
   expression?
4. Does the performance size match the shot size?
5. Does the listener react, and is the reaction visible?
6. Does the action end where the next shot begins?
