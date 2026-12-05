---
name: film-camera-movement
description: "Decide whether and how the camera moves, and what each move means: static, pan, tilt, dolly push-in and pull-out, truck, pedestal, crane, tracking, handheld, steadicam, orbit and arc, zoom, crash zoom, whip pan, dolly zoom. Use when choosing a camera move for a shot, writing camera.movement or camera.preset_ids, staging a move in a 3D blockout, or when a generated move looks like a digital zoom, drifts aimlessly or breaks geometry."
---

# Camera movement

A move must be motivated: it follows a subject, reveals something, or changes
the viewer's relationship to the subject. A move with none of these is
decoration, and generated video adds aimless drift by default. Decide on
stillness first, then argue for movement.

Three execution paths exist, all named in each card's **Spec**:

- `camera.preset_ids` with a camera preset from `list_presets` (kind
  `camera`). The preset compiles model-specific wording for the clip and
  **replaces** `camera.movement`. Use it for a standard move.
- `camera.movement` as free text when the move needs specifics the preset
  lacks: speed, end framing, focus target, what is revealed. Leave
  `preset_ids` empty then.
- A blockout move through `apply_model3d_camera_move` when the move must hit
  an exact layout. `blockout-3d` holds the units and safe amounts.

A push or drift on a still image or graphic is a timeline animation, not a
camera move: see `frame-composition` § Camera moves.

Pick the rig in `camera.equipment`: it sets the texture of the motion
(locked, floating, organic) separately from its direction.

## Moves

### Static / locked-off
- **Purpose**: let the action carry the frame. Composure, observation, comedy
  timing, dread.
- **Reads as**: no camera motion at all. Only the subject and the world move.
- **Use when**: performance or blocking is strong enough to hold, tableau
  compositions, deadpan.
- **Spec**: preset `camera.static`, `camera.equipment` "tripod".
- **Check**: no creeping zoom or drift. Models often add a slow push. Reject it.

### Pan
- **Purpose**: follow lateral action or connect two things in one space,
  making the viewer turn their head.
- **Reads as**: the camera rotates on its axis. No parallax: near and far move
  together.
- **Parameters**: direction, angle covered, speed, start and end subjects.
- **Use when**: following a walker, revealing who is at the other end of a
  room.
- **Spec**: `camera.pan-left` or `camera.pan-right`. Free text: "slow pan
  right from the window to Leo in the doorway". Blockout: `pan`.
- **Check**: verticals stay vertical, and the pan is slow enough to avoid
  strobing (about 30 degrees a second at most).

### Tilt
- **Purpose**: reveal height or scale, link top and bottom: feet to face,
  street to skyline.
- **Spec**: `camera.tilt-up`, `camera.tilt-down`. Blockout: `tilt`.

### Dolly in (push-in)
- **Purpose**: increase intimacy, mark a realisation, build tension, or narrow
  attention to one subject.
- **Reads as**: the camera physically travels toward the subject. The subject
  grows, the background grows more slowly, and foreground objects slide past.
  That parallax separates it from a zoom.
- **Parameters**: start and end distance, focal length, speed and easing,
  duration, focus target, whether the subject also moves.
- **Use when**: a revelation, a discovery, rising suspense, a character
  concentrating or deciding.
- **Avoid when**: on every shot. Repeated pushes flatten into a style tic.
- **Spec**: preset `camera.dolly-in` for a plain push. When the end framing
  matters: `camera.movement` "slow push-in over five seconds from medium to
  close-up, ending on her eyes, focus held on her eyes", `camera.equipment`
  "dolly". Blockout: `pushIn` 0.3 to 0.5.
- **Check**: perspective changes like a physical move, not a digital zoom.
  Background geometry stays stable. The face keeps its identity at the end
  size.

### Dolly out (pull-back)
- **Purpose**: withdrawal, isolation, or a reveal of context that changes the
  meaning of what we saw.
- **Reads as**: the subject shrinks as the world enters the frame.
- **Use when**: endings, loneliness, "the room was full of them all along".
- **Spec**: `camera.dolly-out`, `camera.slow-pull-out`, or
  `camera.pull-back-reveal` when the widening exposes something. Name what is
  revealed in `action` or `camera.movement`. Blockout: `pushIn` with a
  negative amount.
- **Check**: the revealed context is consistent with earlier shots. Models
  invent new geometry at frame edges.

### Truck (crab)
- **Purpose**: move alongside a subject or a surface; slide past foreground
  for depth.
- **Reads as**: the camera moves sideways. Strong parallax between layers.
- **Spec**: `camera.truck-left`, `camera.truck-right`, or
  `camera.parallax-slide` for a layered reveal. Blockout: `truck`.

### Pedestal and crane
- **Purpose**: pedestal changes height without changing the angle. A crane
  rises or descends with a changing viewpoint and often opens or closes a scene.
- **Reads as**: a crane up widens the world and detaches the viewer; a crane
  down settles into the scene.
- **Spec**: `camera.pedestal-up`, `camera.pedestal-down`, `camera.crane-up`,
  `camera.crane-down`. Blockout: `pedestal`, `crane`.

### Tracking / follow
- **Purpose**: travel with a character. The viewer shares their momentum.
- **Reads as**: the camera keeps a constant distance as the subject moves
  through space, ahead, behind or beside.
- **Spec**: `camera.tracking`, `camera.handheld-follow`, or `camera.steadicam`.
  Free text names the side: "tracking shot leading her down the corridor,
  camera backing up ahead of her".
- **Check**: the subject's walk cycle is natural and the background scrolls
  at a consistent speed.

### Handheld
- **Purpose**: immediacy, documentary truth, instability, panic.
- **Reads as**: small organic shakes and reframes, slightly late on the action.
- **Use when**: chaos, intimacy in vérité styles, UGC.
- **Avoid when**: the scene needs calm or formal control.
- **Spec**: `camera.handheld`, `camera.equipment` "handheld". Say how strong:
  "subtle handheld breathing" versus "frantic handheld".
- **Check**: shake stays physical and does not warp the image.

### Steadicam / gimbal
- **Purpose**: fluid travel through space with a human presence.
- **Reads as**: floating, smooth, but not rail-straight.
- **Spec**: `camera.steadicam`, `camera.equipment` "steadicam".

### Orbit / arc
- **Purpose**: heighten a moment, show a subject from changing sides, unite
  two characters in one move.
- **Reads as**: the camera circles the subject. The background sweeps behind.
- **Avoid when**: overused. A full 360-degree orbit is a music-video gesture.
- **Spec**: `camera.arc` for a partial arc, `camera.orbit`,
  `camera.orbit-left`, `camera.orbit-right`. Blockout: `orbit` of 30 to 60
  degrees.
- **Check**: the subject's identity holds as it turns, and the background
  stays one place. Orbits are where generated geometry fails first.

### Zoom
- **Purpose**: change magnification without moving. Reads as an observer's
  attention, and in 1970s styles as a deliberate look.
- **Reads as**: the whole image scales. No parallax: background and subject
  grow together.
- **Use when**: surveillance, documentary, period style, or when the camera
  could not physically approach.
- **Spec**: `camera.zoom-in`, `camera.zoom-out`. Blockout: `zoom`.

### Crash zoom
- **Purpose**: comic or shocking emphasis.
- **Spec**: `camera.crash-zoom-in`, `camera.crash-zoom-out`.

### Whip pan
- **Purpose**: energy, a hidden cut between two spaces or times, a comic
  reaction.
- **Reads as**: a pan so fast the image smears into motion blur.
- **Spec**: `camera.whip-pan`. As a transition, end one shot and begin the
  next on the blur.

### Dolly zoom (vertigo effect)
- **Purpose**: a psychological jolt. The world warps around a fixed subject.
- **Reads as**: the subject keeps its size while the background stretches or
  compresses.
- **Use when**: a single moment of shock or realisation. Once per film.
- **Spec**: `camera.dolly-zoom`. Blockout: `dollyZoom`.
- **Check**: the subject size stays constant. If the model renders a plain
  push, stage it in `blockout-3d` and use the reference video.

### Specialty moves
Presets exist for `camera.fpv-drone-fly-through`, `camera.snorricam` (rig on
the actor, background swings), `camera.through-object-pass`,
`camera.bullet-time` and `camera.speed-ramp`. Each is a strong signature. Use
one only when the piece's style calls for it.

## Rules across moves

- One move per shot, with a start and an end. A combined "push while orbiting
  while tilting" confuses both the audience and the model.
- Motivate the start: the move begins on an action, a line, or a sound.
- End on a composed frame, not mid-drift. Write the end framing.
- Match motion across a cut: a move that ends travelling right cuts best into
  a shot moving right, or into stillness.
- Speed follows tension: slow moves for dread and intimacy, fast ones for
  energy. Ease in and out unless the style is mechanical.
- Stack at most three presets per shot, camera and look together. Two
  camera presets must not conflict. `list_presets` shows each preset's
  `conflicts`.
