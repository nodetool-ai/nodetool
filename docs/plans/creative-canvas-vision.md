# Creative canvas: vision and principles

Status: draft for discussion. No code follows from this page until the
[decisions](#decisions-to-make) are made.

## The idea

**The canvas is the prompt, and the canvas is the answer.**

An artist does not describe a picture to a collaborator. They point, circle,
tear out a reference, put two things side by side, and say "like this, but
colder". The collaborator looks, picks up a pencil, and draws back.

The creative canvas gives an artist and an agent that same table. The artist
shows. The agent looks, shows what it understood, and makes. Neither of them
has to turn the work into a paragraph first.

## One minute at the table

Shot 03 of Midnight Laundry is wrong. The door is lit from the street.

1. The artist draws a wedge of light from the laundromat window across the
   floor. They scribble "warm" in it. They drag shot 01 next to the door so
   the edges touch. They press Enter. They typed no prompt.
2. In two or three seconds, pencil marks appear on the still. The agent has
   shaded the wedge, traced the coat, and written "keep the coat, light from
   inside, color from shot 01".
3. The artist crosses out "color from shot 01" and presses Enter again.
4. Three rough stills arrive beside the door. They are three different ideas
   about the light. The artist scribbles over one and drags another onto the
   door. That is now shot 03. The others fade back.
5. The artist writes "how long does she wait?" under it. The agent puts down a
   short strip with a handle and the sound of the dryers. The artist drags the
   handle until the wait feels right.

The artist used image editing, color reference, take management, a timeline and
sound. They opened none of them.

## Where the prototype is today

The prototype has a good table. Items, ink, frames, live links to documents,
undo and the agent's cursor all work. The conversation still runs through a
text box. This comes from a read of the code, not from a user study.

| Today | Effect |
|---|---|
| Each request is a text string with item ids. Pixels take two more calls: `ui_canvas_view_items` returns an image handle, and `view_image` opens it. | The agent starts blind. |
| That tool renders images, storyboard shots and linked images. Loose ink, notes, diagrams and the layout are not in the picture. | A sketch on empty canvas cannot be seen, and neither can the agent's own diagram. |
| The contact sheet stretches a storyboard still over the whole card. The artist sees a cropped still above a caption. | A circle on a shot can point the agent at the wrong pixels. |
| Vary, Illustrate and Combine send or prefill sentences that we wrote. The selection composer offers counts of 1 to 4 and five input roles. The bottom composer has neither limit. | The controls beside the work limit what can be meant. |
| The agent has 15 canvas tools. None moves, resizes or rewrites an item. None places video or audio. It can edit a linked document through that document's own server tools. | On the canvas itself, the agent can add and delete. It cannot rework. |
| Results stay where they land, with a status such as picked, set aside or approved. | The canvas fills up, and the artist does the filing. |

## The bitter lesson, applied to an interface

Sutton's lesson is that general methods which use more compute beat methods
built on what we know about the problem. Interfaces have the same failure. A
"Vary" button, a role chip and a gesture dictionary each store our guess about
intent. Each guess helps a weak model and limits a strong one.

So we divide the work in one place:

> **We build the physics. The model supplies the meaning.**

**Physics** is what must be instant, exact or trusted. It covers drag, ink,
zoom, undo, playback, saved work, provenance, cost and permission. No model sits
in that path. A better model does not improve it, so we build it by hand and
build it very well.

**Meaning** is everything else. What does this circle refer to? Is this word a
label or an instruction? Which tool does this need? Where should the result go?
We write no rules for these.

One question tests every feature:

> **If the model were ten times smarter tomorrow, would this part get better,
> stay useful, or get in the way?**

If it would get in the way, we do not build it.

| Same act | A good model today | A stronger model, same interface |
|---|---|---|
| Circle a sleeve | Edits the sleeve | Sees that the sleeve breaks continuity with shot 01 and offers both fixes |
| Put five references in a loose pile | Names the shared style | Sees which one does not belong, and why the artist kept it |
| Cross out two takes | Avoids those two | Learns what they had in common and stops offering it |
| Draw a rough curve under a scene | Asks what it means | Reads it as tension over time and recuts to it |

## Principles

### 1. Show, then say

Every act on the canvas is input: ink, position, overlap, order, deletion,
hesitation between two takes, words, and later voice. Words can go anywhere.
The bottom text box is one place to write, and it is not the main one.

We define no gestures. A circle means what it means in that place, at that
moment, to that artist. The model gets the evidence and reads it.

### 2. The agent sees what the artist sees

Each turn carries a picture of the canvas, a close view of where the artist just
worked, and the ordered list of what changed since the agent last looked. Ids
and structure come with the picture, so the agent can act on what it sees.

This is the plank that improves most with better vision models.

### 3. Pencil before ink

The agent's work arrives in pencil: light, provisional, clearly its own. Its
first mark is its reading of the request, on the thing itself. A wrong reading
is corrected by crossing it out, before anything is spent.

Work becomes ink when the artist uses it. They move it, draw on it, build on it
or keep it. Unused pencil fades into the history and can be brought back. It is
never deleted. Use replaces the pick, reject and approve controls.

### 4. Tools come to the work

NodeTool's editors, models and workflows are the agent's abilities. The artist
does not need to know their names. When a decision needs a hand on it, the agent
places an **instrument** beside the work: a light to drag around a face, a
handle on a cut, a dial between two grades, a camera path over a set.

The agent makes the instrument for this one decision. It reacts at once, without
a model call. It leaves when the decision is made. We ship no instrument
catalog. We ship the material that instruments are made from.

### 5. Depth replaces tabs

Zoom is the way between levels. Far out is the film. Closer is the scene, then
the shot, then the layers of one frame. The full editors are at the bottom of
that zoom for people who want them. The work never leaves its place.

### 6. Nothing the agent believes is hidden

What the agent has learned about this project sits on the canvas as an object:
the palette, the rules, "no lens flares". The artist can edit it or cross it
out. Sources, cost and model are one step away from each result. A whole agent
turn is one undo.

### 7. The agent has a point of view

Three options are three ideas. They are not three seeds. The agent may disagree
in the margin, in pencil, once. The canvas is for finding the work as well as
for ordering it.

## The language

Four kinds of thing sit on the canvas. The ten item types of today fold into
them.

| Kind | What it is | Who makes it |
|---|---|---|
| **Material** | A live reference to anything: still, clip, sound, script, shot, 3D scene, workflow | Both |
| **Mark** | A stroke, with its order and time | Both, each in their own hand |
| **Words** | Text, anywhere, at any size | Both |
| **Instrument** | A small live surface the agent writes for one decision | Agent |

Position, closeness and overlap are the grammar. We store them and we do not
interpret them.

The agent needs three verbs in place of 15 tools:

- **Look** at any region, at any scale.
- **Change** anything on the canvas, as one edit to one readable document. The
  model decides the layout.
- **Make**, through the abilities NodeTool already gives its agents.

Models are already good at reading pictures and at writing documents and code.
Each release improves both. A custom vocabulary of tools gets neither gain.

## What leaves the screen

- The Vary, Illustrate, Combine and Compare buttons
- The count selector and the role chips
- The pick and set-aside controls, and the reason field
- The "Use in shot" dialog, because the artist drags the still onto the shot.
  Today this drop works for library images, not for images already on the canvas
- "Open in tab" as the usual route to an editor
- The step log as the main sign of progress, because the pencil shows it

What stays: pan, select, pen, words, undo, stop, and visible cost.

## Where this can fail

- **R1. Waiting.** A strong model needs seconds and a hand needs milliseconds.
  Physics never waits for the model. The pencil reading comes first and streams.
- **R2. Misreading.** It will happen often at first. It must cost one
  cross-out, never a paid render.
- **R3. An empty canvas teaches nothing.** With few buttons, a new person needs
  a first move. The agent can make it in pencil on whatever they drop.
- **R4. Weak or local models.** Without good vision the canvas falls back to
  selection and words, which is the product of today. We say so in the interface.
- **R5. Pen only.** Every act needs a route by keyboard and by words.
- **R6. Instruments are code that a model wrote.** They run sandboxed and change
  the project only through the same permission gate as the agent.

## How we will know

- **Fewer words.** Most turns after the first carry no typed prompt.
- **The upgrade test.** We record real canvases and gestures as fixtures. A new
  model replays them with no change to our code, and the results get better. If
  they do not, our interface is the limit. This needs a canvas that renders and
  edits without a browser, which also opens it to agents over MCP.
- **Cheap corrections.** A wrong reading is fixed in one gesture.
- **Nobody asks where the tool is.**

## The first proof

One loop, before any new surface: **Enter with no text**.

1. Enter sends the picture, the close view and the recent changes.
2. The agent answers with a pencil reading on the work.
3. A cross-out corrects it. A second Enter makes it.
4. The agent uses one edit tool that can change anything on the canvas.
5. The whole turn is one undo.

We test it on ten real tasks with the text box removed. If the artist wants the
text box back in more than half of them, the central idea is wrong. We then stop
and rethink before we build instruments or depth.

If it holds, the order is instruments, then depth, then voice.

## Decisions to make

- **D1. When does the agent act?** Proposal: only on Enter at first. An agent
  that watches and answers on a pause is the goal. It has to earn that by
  reading well.
- **D2. What may it spend alone?** Proposal: pencil is free to make. Drafts run
  inside an allowance the artist sets for the canvas. Anything above it waits
  for a yes. Today each run needs a stated output count.
- **D3. May the agent write instruments as sandboxed HTML?** Proposal: yes. A
  fixed widget set is the gesture dictionary again.
- **D4. Is the canvas one document type or the home of the project?** Proposal:
  aim for the home, and prove the loop as a document first.
- **D5. What is it called?** The [brand lexicon](../BRAND.md#5-lexicon) already
  uses "Canvas" for the node editor. One of them needs another name.
