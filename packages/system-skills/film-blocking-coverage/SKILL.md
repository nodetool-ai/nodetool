---
name: film-blocking-coverage
description: "Stage people in space and plan the shots that cover a scene: blocking and motivated movement, power positions, staging in depth, the 180-degree line, screen direction, matching eyelines, entrances and exits, master-and-coverage plans, shot-reverse-shot, reaction shots, cutaways, and continuity of props and wardrobe across shots. Use when breaking a scene into shots, positioning characters for a storyboard, keeping spatial coherence across generated clips, or fixing cuts where characters seem to swap sides or look past each other."
---

# Blocking and coverage

Blocking is where characters stand and move. Coverage is the set of shots that
records the blocking so it can be cut. Generated video fails here most: each
clip is plausible alone, but the characters swap sides, look at nothing, and
the room rearranges between cuts. Plan the space once, then derive every shot
from that plan.

## Block the scene before shooting it

1. Draw the floor plan in words: the fixed objects (door, window, table) and
   where each character starts. Store it in the board brief or the first
   shot's `notes`.
2. Give each movement a motive: a character crosses to the window because they
   cannot face the other person, not because the shot needs movement.
3. Mark the beats where positions change. A position change is a story event:
   closing distance, retreating, taking the higher ground.
4. Only then break the scene into shots.

### Positions carry meaning
- **Distance**: closing the gap is intimacy or aggression; widening it is
  withdrawal.
- **Height**: standing over a seated character is dominance. Sitting down to
  meet them is a concession.
- **Foreground and background**: the character nearer the camera and larger
  in frame holds the scene; turning a back to camera hides a reaction and
  creates suspense.
- **Barriers**: a table, a doorway or a car roof between two people is a
  relationship in physical form. Removing it is an event.
- **Open and closed**: facing camera opens a character to the audience;
  turning away closes them.

### Movement
Write blocking into `motion` as physical events with counts and destinations:
"he crosses from the door to the window and stops with his back to her", not
"he moves around the room". `film-directing-actors` covers the performance
inside the movement.

## The 180-degree line

Draw an imaginary line through the two characters (or along the direction of
travel). Keep every camera position on one side of it. Then the character on
the left stays on the left in every shot, and their eyelines meet across cuts.

- **Spec**: decide the side once and write it into each shot: "camera on
  Mara's left; Mara frame left looking right, Leo frame right looking left".
- **Crossing the line** is allowed when the audience sees it happen: the camera
  moves across in a shot, a character walks across the line, or a neutral
  shot straight down the line is cut in between. A deliberate jump across the
  line can signal a break in the relationship.
- **Check**: in each pair of consecutive shots, the characters keep their
  sides and look toward each other's positions.

## Screen direction

A character leaving frame right enters the next shot from frame left and
keeps moving left to right. Reversing direction between cuts reads as turning
back. Keep a journey's direction consistent across a sequence; in Western
viewing, left to right reads as forward progress, right to left as returning
or resisting.

## Eyelines

When a character looks at someone off screen, the look lands just beside the
lens, on the side where the other person stands. The closer the look to the
lens, the more intimate. Height matters too: a seated character looks up at a
standing one, and the standing one looks down.

- **Spec**: "she looks just right of camera, slightly up, toward Leo standing".
- **Check**: generated faces often stare into the lens or drift aimlessly.
  Reject a look into the lens unless it is direct address.

## Coverage plans

### Master and coverage
A wide master holds the whole scene. Closer shots cover the same action:
mediums, over-the-shoulders, singles, inserts. The edit cuts between them.
For generation, the master can be short and serve only as the establishing
shot, since every clip is paid for.

### Shot-reverse-shot
The dialogue pattern: an OTS or single on one character, then the matching
shot on the other from the opposite side of the eyeline, same size and lens.
Keep sizes matched until the scene turns, then tighten both sides.

### Reaction shots
The listener's response often carries more than the line. Plan at least one
reaction per key line and give it a performance (`film-directing-actors`).
Hold reactions long enough to read: two seconds or more, and longer at the turn
of the scene. Stage the person so the face stays visible through the whole
change: not turned away, and not covered by hair, a hand or a prop.

### Cutaways and inserts
Objects, hands, the environment. They compress time, give information, and
let the edit cover a continuity gap.

### Oners
A single unbroken shot can replace coverage: the camera moves to reframe as
the blocking changes. It costs no cuts but demands a precise plan. In
NodeTool, a one-take render or a 3D blockout (`blockout-3d`) is the way to hold
the geography.

### A minimum plan for a two-person dialogue
1. Establishing wide: both characters, the room, their positions.
2. Two-shot or medium of both, for the first exchange.
3. OTS on A, OTS on B, matching sizes.
4. Close-ups on both for the turn of the scene.
5. One insert of the object the scene hinges on.
6. One held reaction of the character the scene changes, medium close-up to
   loose close-up.

## Continuity across generated shots

- **Characters**: cast each recurring person as a character entity so the
  face, hair and wardrobe repeat. `storyboard-core` covers entities and locks.
- **Places**: a location entity keeps one room the same room.
- **Props**: name the prop and its state in every shot that shows it: "the
  half-full glass in her right hand". State changes (spilt, broken, picked up)
  must happen on screen or between scenes.
- **Light**: keep the key light on the same side and the time of day fixed
  within a scene. `film-lenses-depth` and the board look carry the rest.
- **Position**: write each character's frame side and facing on every shot,
  derived from the floor plan, so a re-render cannot flip them.

## Review

Read the shots in order and ask:

1. Could a viewer draw the floor plan from the cut?
2. Do the characters keep their sides, or is a line crossing shown?
3. Do eyelines meet across shot-reverse-shot?
4. Does movement keep its screen direction between cuts?
5. Do props and wardrobe stay in the same state?
