---
name: film-lenses-depth
description: "Choose focal length and depth of field for what they do to a shot: wide-angle distortion and depth, normal lenses, telephoto compression, shallow versus deep focus, rack focus, split diopter, anamorphic traits, bokeh, flare and lens character. Use when writing camera.lens on a storyboard shot, deciding what is sharp and what falls away, matching lenses across a scene, or fixing a frame whose space feels wrong."
---

# Lenses and depth of field

A lens choice decides how space is drawn and what the viewer is allowed to
see clearly. Pick it from intent, as `film-language` orders the decisions,
and write focal length and focus together in `camera.lens`: "85mm, shallow
focus on her eyes, background a soft blur".

Focal lengths below are full-frame equivalents, the convention generation
models were trained on.

## What actually changes perspective

Perspective comes from **camera distance**, not from the lens. A wide lens
used close exaggerates depth because the camera is close. A long lens used far
away compresses depth because the camera is far. The focal length only
decides how much of that view is cropped. So when a shot needs compressed
space, the spec is "long lens from far away", and both halves matter.

## Focal length families

### Ultra-wide (14 to 20mm)
- **Purpose**: vast spaces, disorientation, a character swallowed or
  distorted by the world.
- **Reads as**: stretched edges, exaggerated depth, faces bulge when close.
- **Use when**: architecture, cramped interiors made threatening, comic or
  grotesque close-ups.
- **Avoid when**: a flattering portrait.
- **Check**: straight lines near frame edges bend. Accept it only if intended.

### Wide (24 to 35mm)
- **Purpose**: place the character in their environment. Movement through
  space feels fast and immersive.
- **Reads as**: deep space, strong foreground-background separation in size.
- **Use when**: establishing, tracking with a character, handheld intimacy at
  close range, ensemble staging.
- **Spec**: "28mm" or "35mm". 35mm is the common choice for a wide that does
  not look distorted.

### Normal (40 to 58mm)
- **Purpose**: neutral, close to how the eye reads a scene. Honest.
- **Use when**: the film wants to disappear behind the story, documentary
  realism, mediums.
- **Spec**: "50mm".

### Short telephoto (75 to 105mm)
- **Purpose**: portraits and emotional close-ups. Isolates the face.
- **Reads as**: flattering facial proportions, background soft and close.
- **Use when**: close-ups and MCUs of the scene's key moments.
- **Spec**: "85mm".

### Long telephoto (135mm and beyond)
- **Purpose**: compression and voyeurism. Distant layers stack together, the
  camera feels like it is watching from hiding.
- **Reads as**: flat space, crowds packed tight, heat haze, a runner who
  barely seems to advance.
- **Use when**: surveillance, a character trapped among others, sunsets with a
  huge sun, chases toward camera.
- **Spec**: "200mm telephoto from across the street".
- **Check**: compression is consistent: background objects look large and
  close behind the subject.

## Depth of field

How much of the scene, front to back, is sharp. It narrows with a wider
aperture (lower f-number), a closer focus distance, a longer focal length, and
a larger sensor.

### Shallow focus
- **Purpose**: isolate one subject and direct attention. Intimacy, subjectivity.
- **Reads as**: a sharp plane with foreground and background melting into blur.
- **Use when**: close-ups, a character lost in thought, separating a subject
  from a busy location.
- **Avoid when**: the audience must read the relationship between foreground
  and background, or on every shot. Constant shallow focus reads as a lens test.
- **Spec**: "shallow depth of field, focus on her eyes, f/1.8 look". Name the
  focus target.
- **Check**: the right thing is sharp. Models often focus on the nearest face
  or the ear instead of the eyes.

### Deep focus
- **Purpose**: several planes stay readable at once, letting staging carry
  meaning: a child playing in the background while parents argue in front.
- **Reads as**: sharp from near foreground to far background.
- **Use when**: staging in depth, ensembles, wides, comedy where background
  action pays off.
- **Spec**: "deep focus, foreground and background both sharp, wide lens".
- **Check**: generated images bias toward background blur. Restate deep focus
  and describe the background action explicitly.

### Rack focus (focus pull)
- **Purpose**: shift attention within a shot without a cut: from a face to
  the object they notice, or to the person entering behind.
- **Parameters**: start plane, end plane, timing relative to the action.
- **Use when**: the change of attention is itself the story beat.
- **Spec**: preset `camera.rack-focus`, or free text "focus racks from the
  ring on the table to his face as he looks up". Keep the camera otherwise
  still.
- **Check**: focus lands fully on the second subject and stays there.

### Split diopter
- **Purpose**: two subjects at very different distances both sharp, with a
  soft seam between them. Tension and connection in one frame.
- **Spec**: "split diopter: his face sharp in the left foreground, the door
  far behind on the right also sharp". A strong stylistic signature.

## Lens character

Optical traits read as style. Use them as part of the look, consistent across
the piece:

| Trait | Reads as | Spec wording |
|---|---|---|
| Anamorphic | Wide 2.39:1 frame, oval bokeh, horizontal streak flares, slight edge falloff | "anamorphic lens, oval bokeh, blue horizontal flare" |
| Vintage glass | Lower contrast, soft corners, warm flare, gentle halation | "vintage lens, soft contrast, warm flare" |
| Modern clean | Sharp edge to edge, neutral colour, controlled flare | "clean modern lens" |
| Bokeh | The shape and smoothness of out-of-focus highlights | "creamy round bokeh from street lights" |
| Lens flare | Light source hitting the lens; motivated by a visible source | "sun flaring into the lens behind her" |
| Vignette | Darker corners, eye drawn to centre | "subtle vignette" |

Grain, halation and colour response belong to the look. Choose a look preset
from `list_presets` (kind `look`) or follow `color-motion` for a timeline
grade, rather than describing film stock per shot.

## Consistency rules

- Keep a lens plan for the scene: for example 35mm for wides, 50mm for
  mediums, 85mm for close-ups. Random focal lengths per shot make space feel
  unstable.
- In a dialogue exchange, match lens and distance on both sides so the
  characters feel equal, unless inequality is the point.
- When a character's state changes, the lens can change with them: wide and
  deep when they are in control, long and shallow when they are cut off.
- Write the lens on the shot, not in the board style. A style that says
  "85mm" forces every wide into a telephoto look.
