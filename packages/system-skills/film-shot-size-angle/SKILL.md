---
name: film-shot-size-angle
description: "Choose shot size and camera angle for narrative effect: extreme wide, wide, full, medium, close-up, extreme close-up, insert, two-shot, over-the-shoulder, POV, and eye-level, high, low, overhead, ground-level and Dutch angles. Use when deciding how close the camera is and from what height, writing camera.framing and camera.angle on a storyboard shot, or fixing a shot that feels distant, flat or wrongly weighted."
---

# Shot size and angle

Shot size sets emotional distance: the closer the frame, the more the viewer
reads one face and the less they read the place. Angle sets the viewer's
relationship to the subject. Both are chosen from the shot's intent, as
`film-language` orders the decisions.

Write the result in `camera.framing` and `camera.angle`. Both reach the still
and direct-mode clip prompts. For exact camera distances and focal lengths in
a 3D blockout, `blockout-3d` § Framing in numbers holds the figures.

## Shot sizes

Sizes are defined by how much of a standing person fills the frame. Cut
points fall between joints: mid-chest, waist, below the knee. A frame edge
across a neck, wrist or knee reads as an amputation.

### Extreme wide (EWS)
- **Purpose**: scale. The world dominates the person, or the person is absent.
- **Reads as**: the figure is a small element, under a tenth of frame height, or
  not visible at all.
- **Use when**: opening a film or sequence, isolation, journeys, aftermath.
- **Avoid when**: the audience needs to read a face or an object.
- **Spec**: `camera.framing` "extreme wide". Name the landmark that fixes
  place and scale in `action`.
- **Check**: the subject is still findable within one second. Give it contrast
  or a light against the ground.

### Wide (WS) and establishing
- **Purpose**: geography. Where everyone is, where the exits are.
- **Reads as**: whole bodies with room around them.
- **Use when**: the start of a scene, before a cut into closer coverage; when
  movement through space is the action.
- **Avoid when**: the moment is an internal change.
- **Spec**: "wide" or "establishing". In `action`, give every character a
  position relative to a fixed object: "Mara at the counter, Leo by the door".
- **Check**: the spatial relationships match what the closer shots will claim.

### Full shot (FS)
- **Purpose**: the whole body as performance: posture, gait, costume.
- **Reads as**: head to feet, little room above or below.
- **Use when**: dance, fights, character introductions where wardrobe matters.
- **Spec**: "full shot".
- **Check**: feet are in frame. Video models often crop at the ankles.

### Medium wide / cowboy (MWS)
- **Purpose**: body language plus the hands, with the setting still present.
- **Reads as**: from mid-thigh up.
- **Use when**: two or three people talking while doing something; standoffs.
- **Spec**: "medium wide".

### Medium (MS)
- **Purpose**: conversation distance. The default for dialogue that carries
  information rather than emotion.
- **Reads as**: from the waist up. Gestures read.
- **Avoid when**: the line is the emotional peak of the scene. Move closer.
- **Spec**: "medium".

### Medium close-up (MCU)
- **Purpose**: attention on the face while the shoulders still carry posture.
- **Reads as**: from mid-chest up.
- **Use when**: most emotional dialogue, and reactions where posture, light and
  place should keep playing around the face. The workhorse of drama.
- **Spec**: "medium close-up".

### Close-up (CU)
- **Purpose**: the face is the event. Thought becomes visible.
- **Reads as**: head and the top of the shoulders. Headroom shrinks.
- **Use when**: realisations, decisions, a reaction the scene turns on.
- **Avoid when**: overused. If every shot is a close-up, none lands. Keep
  it for the turn of the scene.
- **Parameters**: loose (shoulders and some of the place in frame) for a
  reaction, so the face stays connected to what caused it. Tight when the
  place no longer matters.
- **Spec**: "close-up". Pair with a performance in `motion` per
  `film-directing-actors`. A close-up of a blank face is an empty frame.
- **Check**: facial identity holds through the clip. Eyes are sharp.

### Extreme close-up (ECU)
- **Purpose**: one detail charged with meaning: eyes, a trembling lip, a finger
  on a trigger.
- **Reads as**: a part of the face or object fills the frame.
- **Use when**: peak tension, sensory emphasis, a clue.
- **Spec**: "extreme close-up of her eyes". Always name the detail.
- **Check**: skin and texture hold up. Generated ECUs often go waxy. If so,
  step back to a close-up.

### Insert
- **Purpose**: information the audience must read: a text message, a key in a
  lock, a wound.
- **Reads as**: an object, usually with hands.
- **Spec**: "insert" plus the object in `action`. Keep the hands consistent
  with the wider shot: same sleeve, same ring.
- **Check**: legible text is not a model's strength. Put readable copy on the
  timeline per `caption-titles` or composite it.

## Shots defined by relationship

### Two-shot
- **Purpose**: the relationship is the subject. Who leans in, who pulls away.
- **Spec**: "two-shot", with each person's position and facing in `action`.
- **Check**: both faces stay distinct. Two similar characters blend in
  generation. Separate them by wardrobe colour and hair.

### Over-the-shoulder (OTS)
- **Purpose**: one person's view of the other, with the listener present as a
  shape. Keeps the pair connected across a cut.
- **Reads as**: the near shoulder and back of head soft in the foreground, the
  far face sharp.
- **Spec**: "over-the-shoulder, from behind Leo onto Mara". Keep the near
  person on the same side of frame in every OTS of the scene, per
  `film-blocking-coverage`.
- **Check**: the foreground shoulder does not cover the far face's eyes.

### Point of view (POV)
- **Purpose**: the audience sees through a character's eyes.
- **Spec**: precede it with a close-up of the looker, then "POV of Mara: the
  envelope on the table". The cut sells the POV, not the frame alone.
- **Check**: the camera height matches the looker: seated, standing, a child.

## Angles

Angle is the camera's height and tilt relative to the subject's eyes. The
effects below are tendencies, and context can reverse them.

### Eye level
- **Purpose**: neutrality and equality. The viewer meets the character.
- **Use when**: the default. Departures mean something only against it.
- **Spec**: `camera.angle` "eye level".

### High angle
- **Purpose**: the subject is smaller, watched, vulnerable or overwhelmed.
- **Reads as**: the camera above eye line, looking down. More floor, less sky.
- **Use when**: defeat, surveillance, a child's world seen by adults.
- **Spec**: "high angle". Steeper means stronger.

### Low angle
- **Purpose**: the subject is imposing, heroic or threatening.
- **Reads as**: the camera below the eye line, looking up. Ceilings and sky
  enter the frame.
- **Use when**: a character takes power, a reveal of a threat.
- **Avoid when**: on everyone. A low angle on both sides of a conversation
  cancels out.
- **Spec**: "low angle". For a move that rises into the hero framing, the
  camera preset `camera.low-angle-hero-rise` exists.

### Overhead / bird's-eye
- **Purpose**: pattern and fate. People become shapes on a plan.
- **Reads as**: straight down, 90 degrees.
- **Use when**: choreography, crowds, a body on a floor, maps of action.
- **Spec**: "overhead, top-down". Moving variants: `camera.top-down-rise`,
  `camera.overhead-spiral`.

### Ground level / worm's-eye
- **Purpose**: the world from the floor: feet, wheels, an animal's view.
- **Spec**: "ground level, camera on the floor".

### Dutch angle
- **Purpose**: unease. The world is off its axis.
- **Reads as**: the horizon tilted, typically 10 to 30 degrees.
- **Use when**: disorientation, madness, a scene going wrong. Sparingly.
- **Avoid when**: as a style for a whole piece without reason. It becomes noise.
- **Spec**: "Dutch angle, horizon tilted 15 degrees". Rolling into the tilt
  during the shot: `camera.dutch-roll`. In 3D: the blockout move `dutch`.

## Choosing across a scene

- Move in as the scene intensifies: wide, then medium, then a medium close-up
  or loose close-up at the turn. Jumping straight from wide to extreme close-up is a shock cut. Use
  it when shock is the intent.
- Change size by at least one step between consecutive shots of the same
  subject, or the cut reads as a jump.
- Match sizes across a dialogue exchange. If one person gets close-ups and the
  other mediums, the audience sides with the close-ups. Use that on purpose.
- Vertical 9:16 frames favour medium close-ups and close-ups. Wides lose their
  subject. `film-composition` covers aspect ratio.
