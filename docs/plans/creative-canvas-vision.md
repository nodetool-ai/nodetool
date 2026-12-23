# Creative canvas: vision and principles

Status: second draft, after a review by a second model. No code follows from
this page until the [decisions](#decisions-to-make) are made.

## The idea

**An artist and an agent work on the same picture, and each decision teaches the
next one.**

An artist does not describe a picture to a collaborator. They point, circle,
tear out a reference, put two things side by side, and say "like this, but
colder". The collaborator looks, picks up a pencil, and draws back. Then the
artist corrects one example, and the collaborator can do the rest.

The creative canvas gives an artist and an agent that same table. The artist
shows. The agent looks, shows what it understood, and makes. The artist fixes
one result by hand. The agent learns the fix and carries it through the work.

## The canvas is the process, the storyboard is the state

A storyboard has one place for each shot, so a change hides what was there
before. The canvas shows how the work got there. These rules follow:

- A card is never replaced. Each result is a new card beside its source.
- Each step shows its cause: the source, the notes and words on it, the result.
- A change to an older card starts a branch.
- A choice for the film is a mark on a card. An older choice stays visible as
  "Was in shot 1" or "Was in the film".
- The storyboard keeps its own page and holds the current film.

The first proof is the story of one shot. **Explore on canvas** on a shot with a
still copies its words, still and clip to a new canvas. From there, the creator
makes new stills, clips and takes. The code is in
`web/src/components/creative_canvas/shotStory.ts`. The live storyboard row stays
on the canvas until this proof is accepted. Then it becomes a link card, and
existing canvases need a migration.

## Two minutes at the table

Shot 03 of Midnight Laundry is wrong. The door is lit from the street.

1. The artist draws a wedge of light from the laundromat window across the
   floor. They scribble "warm" in it. They put shot 01 next to the door. They
   press Enter. They typed no prompt.
2. Pencil marks appear on the still. The agent has shaded the wedge, traced the
   coat, and written "keep the coat, light from inside, color from shot 01".
3. The artist crosses out "color from shot 01" and presses Enter again.
4. Three rough stills arrive beside the door. They are three different ideas
   about the light. The artist moves them around to compare them. Nothing
   happens to them. The artist chooses **Keep** on the second one.
5. It is close. The artist narrows the wedge with a handle that the agent put on
   the light, and paints the coat back to its first color.
6. They circle the before and the after, draw a line to shots 04 to 08, and
   write "these too".
7. Five previews appear in pencil. In four the light fits. The fifth is marked:
   "no window in this shot, light from the open dryer?" The artist narrows the
   wedge a little more on shot 03. All five previews follow.
8. The artist keeps the five. The agent renders them at full quality.

The artist used image editing, relighting, masks, take management and a batch
run. They opened none of them, and they built no workflow.

## Where the prototype is today

The prototype has a good table. Items, ink, frames, live links to documents,
undo and the agent's cursor all exist. The conversation still runs through a
text box. This comes from a read of the code, not from a user study.

| Today | Effect |
|---|---|
| Each request is a text string with item ids. Pixels take two more calls: `ui_canvas_view_items` returns an image handle, and `view_image` opens it. | The agent starts blind. |
| That tool renders images, storyboard shots and linked images. Loose ink, notes, diagrams and the layout are not in the picture. | A sketch on empty canvas cannot be seen, and neither can the agent's own diagram. |
| The contact sheet stretches a storyboard still over the whole card. The artist sees a cropped still above a caption. | A circle on a shot can point the agent at the wrong pixels. |
| Agent ink is red by default, and the contact sheet tells the agent that red strokes are the artist's. | The agent can read its own mark as an instruction. |
| Vary, Illustrate and Combine send or prefill sentences that we wrote. The selection composer offers counts of 1 to 4 and five input roles. The bottom composer has neither limit. | The controls beside the work limit what can be meant. |
| The agent has 15 canvas tools. None moves, resizes or rewrites an item. None places video or audio. It can edit a linked document through that document's own server tools. | On the canvas itself, the agent can add and delete. It cannot rework. |
| Canvas undo restores items, relationships and requests. It does not reverse a saved storyboard edit. | One agent turn is not one undo. |

## The bitter lesson, applied to an interface

Sutton's lesson is that general methods which use more compute beat methods
built on what we know about the problem. Interfaces have the same failure. A
"Vary" button, a role chip and a gesture dictionary each store our guess about
intent. Each guess helps a weak model and limits a strong one.

The lesson has a limit. More intelligence improves a guess about intent. It
cannot decide for an artist who has not decided yet, and it cannot give consent.
So we divide the work in three:

> **The artist supplies the meaning. The model proposes interpretations. The
> product preserves agreements.**

- **The model's part** is open. What does this circle refer to? Is this word a
  label or an instruction? Which ability does this need? We write no rules for
  these.
- **The product's part** is exact. It covers drag, ink, zoom, playback and undo.
  It also covers what was agreed: what is kept, what is locked, what may be
  spent. No model sits in that path.

Two questions test every feature:

> **If the model were ten times smarter tomorrow, would this part get in the
> way?** If yes, we do not build it.
>
> **Does this control state a creative decision, or does it expose how the
> software works?** We keep the first kind and remove the second.

"Keep this face in these shots" passes both. Two human experts need it too, and a
better model honors it better. "Reference role: composition" fails both.

| Same act | A good model today | A stronger model, same interface |
|---|---|---|
| Circle a sleeve | Edits the sleeve | Sees that the sleeve breaks continuity with shot 01 and offers both fixes |
| Put five references in a loose pile | Names the shared style | Sees which one does not belong, and asks if that is the point |
| Correct one shot and point at five | Copies the change | Adapts it to each composition and says where it does not fit |
| Draw a rough curve under a scene | Asks what it means | Reads it as tension over time and proposes a recut |

## Principles

### 1. Teach by example

This is the center of the canvas. The artist corrects one thing by hand. The
before and the after are the instruction.

The agent infers the change, previews it on other work, and adapts it to each
case. It marks the cases where it is not sure. The artist can revise the example
and watch the previews follow.

The result is a **lesson**. It stays on the canvas, it can be used again, and it
can become a NodeTool workflow. The artist made a tool without naming one. This
gives a stronger model a harder and more valuable problem.

### 2. Reading is open, consequences are explicit

Every act on the canvas is evidence: ink, position, overlap, order, words, and
later voice. We define no gestures. A circle means what it means in that place,
at that moment.

Evidence never commits anything. An artist must be free to move a take only to
make room. A small set of acts has consequences, and they always do the same
thing:

- **Keep** makes a result part of the work.
- **Lock** protects a region, a face or an item from change.
- **Place** puts a kept result into a shot or a cut. The target says what it will
  replace before the artist lets go.
- **Undo** reverses the last step. An agent turn is one step, with its edits to
  linked documents.
- **Allow** raises what the agent may spend.

### 3. The agent sees what the artist sees

Each turn carries the real view, a sharp crop of where the artist worked, and
the ordered list of what changed since the last look. Marks come apart from the
pixels under them, with their author. Clips come with their time range, the
frames around it and the sound.

The picture must match the screen exactly. A perfect reading of a stretched
picture is still wrong.

### 4. Pencil before ink

The agent's work arrives in pencil: light, provisional, clearly its own. Its
first mark is its reading of the request, on the thing itself. A wrong reading
is corrected by crossing it out, before a paid render.

Pencil becomes ink only when the artist keeps it. Pencil that is not kept fades
into the history when the artist moves on. It is never deleted.

### 5. Tools come to the work

NodeTool's editors, models and workflows are the agent's abilities. The artist
does not need to know their names. When a decision needs a hand on it, the agent
places an **instrument** beside the work: a light to drag around a face, a
handle on a cut, a dial between two grades.

An instrument has two halves. The surface can be anything the agent writes. The
action under it is one of the product's typed, local, undoable operations, so it
reacts at once and tells the truth. A light handle with no relighting under it is
only a handle. The instrument leaves when the decision is made.

### 6. Depth replaces tabs

Zoom is the way between levels. Far out is the film. Closer is the scene, then
the shot, then the layers of one frame. The full editors are at the bottom of
that zoom for people who want them.

### 7. Agreements are visible

What the artist kept, locked and taught sits on the canvas as objects. So does
what the agent believes about the project: the palette, the rules, "no lens
flares". The artist can edit or remove each one. Sources, cost and model are one
step away from each result.

### 8. The agent has a point of view

Three options are three ideas. They are not three seeds. The agent may disagree
in the margin, in pencil, once.

## The language

Five kinds of thing sit on the canvas. The ten item types of today fold into
them.

| Kind | What it is | Who makes it |
|---|---|---|
| **Material** | A live reference to anything: still, clip, sound, script, shot, 3D scene, workflow | Both |
| **Mark** | A stroke, with its author, order and time | Both, each in their own hand |
| **Words** | Text, anywhere, at any size | Both |
| **Instrument** | A small live surface for one decision | Agent |
| **Agreement** | A lock, a rule or a lesson, with the things it covers | Artist, or proposed by the agent |

Position, closeness and overlap are the grammar. We store them and we do not
interpret them.

The agent has three verbs in place of 15 tools:

- **Look** at any region, at any scale, or at any moment of a clip.
- **Change** the canvas in one transaction. It holds precise operations, such as
  insert, transform, patch, mask, link, fork, replace, trim and remove. The model
  decides the layout. The product rejects a change made against an old revision,
  and it refuses a change to something locked. The answer shows the resulting
  picture, so the agent can check its work.
- **Make**, through the abilities NodeTool already gives its agents.

## What leaves the screen

- The Vary, Illustrate and Combine buttons
- The count selector and the role chips
- The "Use in shot" dialog, because the artist places the still on the shot.
  Today this drop works for library images, not for images already on the canvas
- "Open in tab" as the usual route to an editor
- The step log as the main sign of progress, because the pencil shows it

What stays: pan, select, pen, words, compare, keep, lock, undo, stop, and
visible cost. The text box stays too. It is one place to write among many.

## Where this can fail

- **R1. Waiting.** A strong model needs seconds and a hand needs milliseconds.
  The product never waits for the model. The pencil reading comes first and
  streams.
- **R2. Misreading.** It will happen often at first. It must cost one
  cross-out, never a paid render.
- **R3. A lesson applied too widely.** A lesson reaches only the things the
  artist points at. Everything else needs a new yes.
- **R4. Undo across documents.** A turn can change a storyboard and a timeline.
  One undo must reverse all of it, and it must respect later edits by the artist.
- **R5. An empty canvas teaches nothing.** A new person needs a first move. The
  agent can make it in pencil on whatever they drop.
- **R6. Weak or local models.** Without good vision the canvas falls back to
  selection and words. We say so in the interface.
- **R7. Pen only.** Every act needs a route by keyboard and by words.
- **R8. Instrument surfaces are code that a model wrote.** They run sandboxed.
  They reach the project only through the typed operations.

## How we will know

- **Lessons transfer.** One correction fixes the next shots with little or no
  more help.
- **The upgrade test.** We record real canvases and corrections as fixtures. A
  new model replays them with no change to our code, and the results get better.
  If they do not, our interface is the limit. This needs a canvas that renders
  and edits without a browser, which also opens it to agents over MCP.
- **Agreements hold.** Nothing locked or kept ever changes by accident.
- **Nobody asks where the tool is.**

## The first proof

The question: **can the agent learn one correction and carry it to other shots?**

We build one loop and nothing else:

1. Enter sends the exact view, the crop, the marks and the recent changes. Text
   is optional.
2. The agent answers with a pencil reading on the work. A cross-out corrects it.
3. The agent changes the canvas through one transaction that can be undone whole.
4. Keep and Lock work.
5. The artist corrects one result and points at others. The agent previews the
   same change on them.

**Gate A, sight.** We take ten marked canvases. The agent must name the marked
region and its author correctly in at least nine. If it cannot, we fix the
picture before we test anything else.

**Gate B, transfer.** Ten artists fix the lighting in one shot and ask for two
more. Each does this in the current prototype and in the new loop, on different
shots and in mixed order, with the same model and render budget. It passes when
all of these are true:

- At least eight artists accept both other shots with at most one more
  correction each.
- The median time falls by half.
- No locked region and no original changes by accident.

The Midnight Laundry sample has a note that states the light direction and the
coat rule. We remove it for the test, because it gives away the answer.

If Gate B fails after Gate A passes, teach by example is not ready as the center.
We rethink before we build instruments or depth. If it holds, the order is
instruments, then depth, then voice.

## Decisions to make

- **D1. When does the agent act?** Proposal: only when asked, at first. Later it
  can watch and preview, if the artist turns that on and can interrupt it.
- **D2. What may it spend alone?** Proposal: a visible allowance for each canvas.
  It counts model use as well as renders. Anything above it waits for a yes.
- **D3. May the agent write instrument surfaces as sandboxed HTML?** Proposal:
  yes, on top of typed operations. The operations come first. The reviewer would
  hold HTML back for longer. A fixed widget set limits the model again.
- **D4. Is the canvas one document type or the home of the project?** Proposal:
  aim for the home, and prove the loop as a document first.
- **D5. What is it called?** Proposal: this is the Canvas, and the node editor
  becomes the Workflow Editor. The [brand lexicon](../BRAND.md#5-lexicon) uses
  "Canvas" for the node editor today, so it changes in the same step.
