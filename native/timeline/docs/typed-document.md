# Typed timeline document

This document specifies the move of the native timeline document from a
`QJsonObject raw` tree to generated C++ structs in a persistent tree. It records
the decisions, the risks, the migration steps and the open questions.

Related files:

- [TimelineModel.h](../src/model/TimelineModel.h) and
  [TimelineModel.cpp](../src/model/TimelineModel.cpp): the document owner, the
  undo commands and the notifications.
- [TimelineTypes.h](../../timeline-player/src/model/TimelineTypes.h) and
  [TimelineJson.h](../../timeline-player/src/model/TimelineJson.h): the
  hand-written types and the parser of today.
- [timeline.ts](../../../packages/protocol/src/api-schemas/timeline.ts): the
  Zod schema.
- [generate-timeline-cpp.ts](../../../packages/protocol/scripts/generate-timeline-cpp.ts):
  the generator.
- [Native rules](../../AGENTS.md): ownership and thread rules that apply to
  all code in this design.

## Problem

`nt::Timeline`, `nt::Track` and `nt::Clip` each hold two copies of the same
data: hand-written typed fields and a `QJsonObject raw`. The `raw` copy is the
authority. The typed copy is a cache that the parser derives from it.

This layout has these costs:

- An edit function receives the full `raw` object and returns a new one.
  `TimelineModel` then compares the top-level keys and parses the changed
  parts again.
- `DocumentCommand` stores two full `raw` documents for each undo entry. A
  note-only edit also stores two compact typed snapshots, and its undo has a
  special fast path with a fallback to a full replay.
- `ChangeSet::recordNoteRanges` compares two `QJsonArray` note lists element by
  element to find the changed rows.
- `TrackListModel` compares `raw` objects to find the changed rows.
- The hand-written parser can drift from the Zod schema. No check finds the
  drift.
- The sync merge, the history rebase and the settlement all operate on JSON.
  Each result goes through the parser again.

## Goals

- One schema source. The C++ types follow the Zod schema, and a check fails
  when they drift.
- One copy of the data. The typed tree is the authority. `raw` is deleted.
- An edit copies only the path from the root to the changed node.
- An undo entry holds two root pointers. Undo and redo swap the root.
- The model finds the changed document rows by pointer comparison, with no
  JSON comparison. Runtime changes keep their own invalidation (D19).
- The save worker reads a snapshot with no lock.
- A document that goes through load and save keeps every key, known or
  unknown.

The render and audio snapshot design (`TimelineSource::snapshot()`) and the
wire format do not change.

## Decisions

### D1: The Zod schema in `timeline.ts` is the single source

The generator walks `schema._zod.def` directly and writes the C++ structs with
`fromJson` and `toJson`. There is no JSON Schema step.

Reason: the server validates with this schema, and the web editor infers its
types from it. A JSON Schema export loses `.meta`, defaults and discriminators
that the generator needs. A second hand-written description drifts.

The mapping rules:

| Zod | C++ |
|---|---|
| `.refine`, `.superRefine` | Skipped. The server validates. The generator writes each skipped rule to a manifest. |
| `.trim()` | No change on decode. `fromJson` keeps the wire value. |
| `z.json()` | `QJsonValue` |
| `.transform`, `.preprocess`, an unknown def kind | The generator stops, unless `.meta({cpp})` names a hand-written function. |
| An array | An immer container or `std::vector`, by the element type (D15) |

Reason for the stop: a silent skip of a transform changes the data that the
client reads. A stop makes the author decide. Reason for the manifest: a
reviewer can see which server rules the client does not enforce.

`fromJson` does no normalization. It does not trim a string, and it does not
change the case or the form of a value. An edit function trims a value only
when the edit writes that field.

Reason: a decode that trims changes a document that the user did not edit.
The load and save round trip is then not lossless, `reconcile` finds a
difference from the server document, and the save state shows an edit that
does not exist.

The drift check is `npm run generate:timeline-cpp:check`. It generates into
memory and fails when the output differs from the checked-in files.

### D2: Every generated object keeps a `QJsonObject extras`

`fromJson` moves each key that the schema does not name into `extras`.
`toJson` writes the typed fields and then the `extras` keys.

Reason: a newer server or a web client can write fields that this build does
not know. A save from this build must not delete them. With `extras`, a load
and save round trip is lossless. `extras` is the only place where document
content stays as JSON.

### D3: The tree is persistent and uses immer

[immer](https://github.com/arximboldi/immer) is a header-only library with the
Boost license. The tree uses three shapes:

- `Rows<T>` is `immer::flex_vector<immer::box<T>>`. It holds the tracks and
  the clips. The box gives each row an address for D5.
- `List<T>` is `immer::flex_vector<T>`. It holds every other list of objects.
- `std::vector<T>` holds a list of scalar values.

D15 gives the rule that selects the shape.
[Generated code](#generated-code) gives the exact types and the memory policy.
The tree does not use `immer::map`. The schema has no keyed collection, and
the id indices are runtime data (D13).

A node is immutable after construction.

Reason for a persistent tree: an edit of one note in a clip with many notes
must not copy the note list. `flex_vector` gives insert, erase and update in
logarithmic time and shares the unchanged leaves with the previous version.

Reason for shared ownership ([native rule 1](../../AGENTS.md#ownership)): the
UI thread, the render thread, the save worker and the undo history hold the
same node at the same time. No one of them outlives the others, so a unique
owner does not exist.

### D4: An undo entry stores root snapshots

`DocumentCommand` holds `before` and `after` as root pointers. `undo()`
installs `before`. `redo()` installs `after`. The command holds no JSON and no
replay function.

Reason: the two roots share every node that the edit did not touch. The entry
costs the copied path only. The note-only fast path, its epoch check and its
replay fallback are deleted, because every undo is a root swap.

One rule from `replaceFromHistory` stays: undo and redo keep the current
`projectId`. The swap copies the root node with the current `projectId` when
the two differ.

### D5: Change detection uses pointer equality

Two nodes with the same address are equal. A walk of the old tree and the new
tree in parallel stops at each pair of equal pointers. The walk returns the
`ChangeSet` with the exact changed rows and fields.

Reason: the walk visits only the changed paths. It replaces
`differingKeys`, the `raw` comparison in `TrackListModel` and
`recordNoteRanges`. The same walk serves an edit, an undo, a settlement and an
adopted external change, so each of them gives the same notifications.

The walk sees document changes only. A change of runtime data gives no new
root, so the walk reports nothing for it. D19 covers these changes.

### D6: A drag is one undo entry

Each step of a drag commits a root. The steps fold into one entry with
`QUndoCommand::mergeWith`, as `commitEdit` does now with `mergeId` and
`continuation`. A multi-part edit uses a macro. The merged entry keeps the
first `before` and the last `after`.

Reason: the intermediate roots are released when the entry merges, so a long
drag holds no more memory than a single edit.

### D7: Step 2 measures history memory and enforces no byte budget

The history has no byte budget in the initial migration. `QUndoStack` stays
(D10), and it has no entry limit now. No code computes a byte cost for an
entry. Step 2 measures the memory of the history with two measurements that
do not depend on the D5 walk:

- **Allocations.** The test binary counts the live bytes of the process
  before and after a known sequence of edits. A counting `operator new` gives
  the bytes of the immer nodes, because `cpp_heap` sends each node there. The
  heap statistics of the platform give the bytes of the Qt buffers.
- **Chunks visited for each edit.** A benchmark counts the chunks that the D5
  walk visits and the nodes that an edit copies. The count must depend on the
  tree depth, not on the list length.

A decision on a byte budget and on a history class that enforces it follows
these measurements (Q10).

Reason: the walk cannot give the exact bytes that an entry retains.

- The public interface of immer gives the leaf chunks of a container. It
  gives no inner branch node and no node size.
- `QString` and `QJsonObject` share their buffers between copies. The walk
  cannot see how many owners a buffer has.
- A sum over the history counts each node one time only if the `before` root
  of each entry is the `after` root of the entry below it. Nothing enforces
  this. A settlement replaces the `after` root of one command, also for a
  command that is not at the undo cursor. `rebaseHistory` writes both roots
  of every command again.

A wrong cost is worse than no cost, because a budget would then drop an entry
too early or too late.

The history memory still falls in step 2 with no budget. Two roots share each
node that an edit did not touch (D4), so an entry adds the copied path only.
The sharing holds only when each large value is one shared node. These values
are nodes with an address:

- a row (`Box<T>` in `Rows<T>`)
- a list (`List<T>`), which includes the analysis samples
- a blob (`Box<QString>`), which includes each plugin state (D15)

### D8: A worker reads a snapshot with no lock

`documentSnapshot()` returns the root pointer. The save worker holds the
pointer and reads the tree while the UI thread makes new roots.

Reason: the nodes are immutable, so a reader needs no lock. The reference
counts stay atomic. Do not define `IMMER_NO_THREAD_SAFETY`. `QString` and
`QJsonObject` in a node are also safe for concurrent reads of a constant
value.

An immer transient is not safe across threads. A transient lives only inside
one edit function on the UI thread.

### D9: JSON exists only at the boundaries

The boundaries are:

- load (`fromJson`)
- save (`toJson` on the save worker)
- sync (the server document and the merge document)
- the payload of an agent `applyEdit` call

All code between the boundaries reads typed fields.

Reason: each JSON read in the editor is a string lookup and a variant
conversion. It also hides schema errors until run time.

### D10: `QUndoStack` stays for the initial migration (was Q1)

This decision reverses the first D10, which replaced `QUndoStack` with a
dedicated history class. The user approved the reversal.

`TimelineModel` keeps its `QUndoStack`. `DocumentCommand` stays a
`QUndoCommand` and holds two roots (D4). QML and C++ users of `undoStack`
do not change. The three `const_cast` sites stay (`TimelineModel.cpp`,
`AssistantCommands.cpp`), because `QUndoStack` gives a command as `const`.

Reason: the only reason for a custom class was the byte budget, and D7 shows
that the cost of an entry cannot be computed exactly. The settlement and the
autosave clean state also depend on the exact behavior of `QUndoStack`
(`index`, `count`, `setClean`, `resetClean`). A change of the document type
and a change of the history class in the same step make a failure hard to
find.

A custom history class is a later decision (Q10). It needs the two
measurements of D7 first.

### D11: `timeline-player` reads the generated types (was Q3)

Step 2 kept `TimelineTypes.h` as the only document form of the player.
Step 3 amends this decision. The generated `TimelineSchema.h` and
`TimelineSchema.cpp` move to `timeline-player/src/model/generated/`, and
`nodetool_timeline_scene` compiles them and links immer through
`native/cmake/Immer.cmake`. The timeline links them through the player, as
before for `TimelineTypes.h`.

`TimelineModel::snapshot()` continues to project the typed root into
`nt::Timeline`. The projection keeps the runtime fields (resolved media paths,
mixer overrides, the parsed scene) and adds the typed nodes:
`nt::Timeline::root`, `nt::Track::node` and `nt::Clip::node`. A row shares its
node with the root, so the projection copies no document data. A player file
reads a document field from the node, and a key that the schema does not name
from `extras`. Step 3.5 deletes the `raw` members.

Reason: the player read about 118 document fields from `raw`. A second
hand-written form of these fields would repeat D1's single source, so the
player reads the generated form. The generated code depends only on Qt Core
and immer, so the player stays free of links to `native/timeline`.

### D12: CMake `FetchContent` adds immer at a pinned tag (was Q9)

A shared `native/cmake/Immer.cmake` file fetches immer with `FetchContent` at a
pinned tag. It also accepts `FETCHCONTENT_SOURCE_DIR_IMMER` for offline builds
and `timeline_player_first_configure`.

Reason: `native/cmake/Juce.cmake` and `native/account/CMakeLists.txt` already
use `FetchContent` at pinned tags with `FETCHCONTENT_SOURCE_DIR_*` overrides,
and D11 keeps immer outside `timeline-player` in step 2.

### D13: Runtime data has two homes, by its key (was Q2)

Runtime data is not in the schema and not in the tree.

- **Derived indices** are a function of the document: the clip id index,
  `m_trackClipIndices` and `m_trackMaxEnds`. One `DocumentIndex` struct holds
  them. `TimelineModel` owns one instance and stores the root that it was
  built from. The stored root keeps each node alive, so an address in the
  index cannot refer to a freed node. The model builds the index again only
  when the identity of `clips` or `tracks` differs from the stored root. An
  edit that changes no id, no `trackId`, no `startMs` and no `durationMs`
  keeps the index.
- **Media paths** stay in `m_media` and `m_mattes` on `TimelineModel`, as
  they are now. The key of `m_media` is the media identity (`mediaKey`). The
  key of `m_mattes` is the `assetId` of `generatedMatte`. `mediaKey` becomes a
  function of `schema::TimelineClip`. It reads `mediaType` and
  `currentAssetId` from typed fields. It reads `mediaPath`,
  `originalMediaPath` and `audioPath` from `extras`, because the schema does
  not name them.

Reason: a clip edit, a split and an undo each make a new clip node for the
same media, so a node address is not a media identity. `registerMedia` also
changes a path at a later time with no document change. A wrapper node
`{box<Clip>, ResolvedMedia}` has the same two faults, so it is rejected.
`TimelineModel::snapshot()` continues to join the paths into `nt::Clip` for
the player (D11).

### D14: Clips are one flat list (was Q4)

The root holds one `Rows<TimelineClip>` list in document order. A track holds
no clip list. Each clip names its track with `trackId`.

Reason: `timelineDocument` and `timelineSequenceResponse` in `timeline.ts`
hold one `clips` array, and `timelineTrack` has no `clips` field. A list for
each track is a second layout that `fromJson` and `toJson` must map, and it
loses the document order that `clipAt` and `effectClips` use. A lane gets its
clips from `m_trackClipIndices` in `DocumentIndex` (D13).

### D15: The element type selects the container (was Q5)

The generator selects the container of each array with this rule:

| Array | Container |
|---|---|
| `tracks` and `clips` on a root type | `Rows<T>` |
| Every other array of a generated struct or a variant | `List<T>` |
| An array of a string, a number, a boolean, an enum, a tuple or `QJsonValue` | `std::vector<T>` |

The same decision covers a large string, which this document calls a blob:

| String | Type |
|---|---|
| A string with a schema limit of 65,536 characters or more | `Box<QString>` |
| Every other string | `QString` |

The three plugin `state` fields have the limit `VST_STATE_MAX_CHARS`, so each
one is a blob. The analysis samples are `List<T>` by the array rule.

The rule replaces the `SHARED_COLLECTION_FIELDS` name set in the generator.
The schema needs no `.meta({cpp: {persistent: true}})` annotation.

Reason: a copy of a struct copies each `std::vector` member in full. The root
holds `markers` (500 entries in `StressDocument.h`), `transcript` and
`mediaTracks`, so every edit would copy them. A clip holds effect analysis
samples (18,000 entries allowed), keyframes (4,096) and controller points
(4,096). A track holds chords (4,096) and automation points (10,000 for each
lane). With `List<T>`, a struct copy costs one reference count for each list,
and the cost does not depend on the list length. A rule by element type needs
no list of names that can drift from the schema. A blob in a box has one
address, so the D5 walk sees with one pointer comparison that a state did not
change.

The cost is one or two allocations for each non-empty small list (R9). An
empty list makes no allocation.

### D16: A typed `validate` function runs the rules that an edit can break (was Q6)

The generator does not turn a `.refine` into C++. A hand-written
`validate(const Document&, const ChangeSet&)` function in `nt::app` runs these
rules on the changed clips and tracks:

- A clip does not hold both `pattern` and `notes`.
- The rules for notes, controller lanes and pitch expression that
  `MidiNotes.cpp` enforces now.
- The step pattern rules of `validateStepPattern`.
- The sampler zone rules that `SamplerEdits.cpp` enforces now.
- Each clip names a track that exists.

`validate` runs in two places: on the full document after `fromJson` at load,
and on the changed paths in `applyEdit` before the commit. A failed rule at
load gives the load error that the parser gives now. A failed rule in an edit
rejects the edit.

Each entry in `skipped-refinements.json` gets a `client` field with one of two
values: the name of the `validate` rule that covers it, or `server-only` with
a reason. The generator check fails for an entry with no `client` field.

Reason: a local `.timeline.json` file has no server, so the client is the
only validator for it. The client enforces these rules now, and the typed
path must not lose them. The production and generation rules stay
`server-only`, because only the server writes these fields.

The forward unions need no added check. `fromJson_ClipEffect` and
`fromJson_ClipTransition` try the known types first, by the `type`
discriminator. An object with a known type always becomes the known struct,
and a field with a wrong JSON type goes to `extras`. Only an unknown type
reaches the forward struct. A generator test pins this order.

### D17: A note id is a `QString` (was Q7)

`MidiNote::id` stays `QString`. There is no interned id and no fixed-size id
type.

Reason: note ids are arbitrary strings, and `resolveNoteId` in `MidiNotes.cpp`
matches a 12-character prefix. An interner is static mutable state
([native rule 14](../../AGENTS.md#lifetime)) that every thread reads (D8). A
second id field is not in the schema (D1). `MidiNote` also holds `expression`
and `extras`, so it is not trivially copyable with any id type. A clip holds
at most 4,096 notes, and `m_noteIndex` in `PianoRollController` gives the
lookup by id.

### D18: 256 MB and a floor of 10 entries are targets, not limits (was Q8)

The user decided that the history shares each unchanged object between all
entries, and that a budget counts only the bytes that one entry holds.

No code enforces a budget in the initial migration (D7, D10). The two values
stay as the targets that the step 2 measurement checks: the measured live
bytes of the stress history stay below 256 MB, and 10 entries that each
change one full-size plugin state stay below 256 MB. If Q10 gives a custom
history class, these values are its start values.

Reason for the targets: a plugin state that did not change is the same
`Box<QString>` node in each root. It costs its bytes one time for the full
history. One state allows 8,000,000 characters (`VST_STATE_MAX_CHARS`), which
is 16 MB in a `QString`. A history of 1,000 note edits on a track with this
state holds 16 MB for the state and the copied paths of the edits. It does
not hold 16 GB. Only an entry that changes a blob adds the bytes of the blob.
10 entries that each change one full-size state hold 160 MB.

Three rules keep the sharing complete:

- A blob is a `Box<QString>` (D15). A copy of the parent struct copies one
  pointer.
- `reconcile` keeps the old node when a parsed node is equal. A settlement or
  a JSON edit then adds no second copy of a state or of a sample list.
- An edit replaces a blob only when the content differs. The setter of a blob
  field compares the content first and keeps the old box when it is equal.

### D19: Runtime invalidation stays next to the document ranges

A QML row shows document fields and runtime data. The D5 walk reports the
document fields. Each runtime change keeps an explicit invalidation that
names the rows and the roles:

- **Resolved media paths.** `registerMedia` and the matte registration change
  `mediaPath`, `audioPath` or `generatedMattePath` with no new root. They
  continue to call `markClipsChanged` with the clip ids.
- **Stacking.** A change of one clip can change `StackingIndexRole` of a
  neighbor row whose clip node did not change. `LaneClipModel` keeps its
  `restacked` set and emits the role for each row in the set.

`ChangeSet` is the union of the walk result and the runtime marks.

Reason: `LaneClipModel::updatePool` now compares `raw`, `mediaPath` and
`audioPath`, and it adds each restacked clip. A model that compares only
document nodes shows an old thumbnail after a media download and a wrong
stacking order after a move.

### D20: Settlement and history rebase stay two functions

The two rebase policies are different, and one function cannot do both.

- `rebaseDocumentDelta` (settlement) patches fields recursively. If the
  server changed one key of a top-level object and the user changed a sibling
  key, the result keeps both changes.
- `rebaseHistoryDocument` (history) pairs the rows of each collection by id.
  It replaces each other top-level value in full when `before` and `after`
  differ. A sibling key that differs in `snapshot` is lost by design, as in
  the merge scalars.

Both JSON functions stay in service until the root migration is complete.
Each one then gets its own typed port (see [Rebase](#rebase)).

Reason: a common `rebase()` must select one policy for a changed top-level
object. With the history policy, a settlement loses a local edit of a sibling
field. With the settlement policy, undo after an external change gives a
document that differs from the merge result.

### D21: An asynchronous edit binds to the root that it captured

Some edits wait for a worker or for another process and do not come from the
registry. The plugin tools are the case of today: `AssistantCommands`
captures the document, calls the plugin host on a worker, and applies the
reply with an edit lambda on the UI thread. The typed port keeps each part of
this protocol explicitly (see
[Asynchronous plugin edits](#asynchronous-plugin-edits)).

Reason: these edits do not go through a registered edit function, so a port
of the registry does not reach them. They have their own conflict rule, and a
port that loses the rule lets a late reply overwrite a newer edit.

### D22: A save result binds to the root that the save captured

Each save request holds the root that it captured on the UI thread. When the
result arrives, the controller records this captured root as the saved root.
It never records the root that is current at that time. The document is
clean only when the save projection of the current root equals the save
projection of the saved root.

Reason: the typed design moves the encoding to a worker, so an edit can occur
between the capture and the acknowledgement. A handler that reads the current
document at that time marks the newer edit as saved, and the edit is lost on
close.

### D23: Optional and nullable sub-objects are boxed in `Box<T>`

The generator wraps every optional or nullable field whose underlying schema
type is a generated struct or variant in `Box<T>` (`std::optional<Box<T>>` or
`std::optional<Nullable<Box<T>>>`). Required non-nullable sub-objects stay
inline. R9 and D18 targets stay unchanged.

Reason: `TimelineClip`, `TimelineTrack`, `MidiNote` and `Document` carry many
rarely populated optional sub-objects (`textStyle`, `shapeStyle`, `pattern`,
`instrument`, `expression`, `setup`). Storing them inline inflated
`sizeof(TimelineClip)` to 7,520 B and `sizeof(MidiNote)` to 288 B, causing the
100-edit D18 test to exceed 1 MB (1.10 MB) and stress load heap to balloon.
Boxing optional sub-objects reduces `sizeof(TimelineClip)` to 2,288 B,
`sizeof(TimelineTrack)` to 336 B, `sizeof(MidiNote)` to 128 B and
`sizeof(Document)` to 656 B, brings end-to-end stress load heap below legacy
(11.51 MB vs 21.48 MB, -46%) and brings the 100-edit D18 test to 432 KB (< 1 MB).
Copying a parent struct also copies one pointer per populated sub-object and
`immer::box::operator==` short-circuits on pointer equality.

### D24: `flex_vector::impl()` is allowed behind one wrapper at pinned immer v0.9.1

The D5 equal-size tree walk uses `immer::flex_vector::impl()` to prune shared
inner RRB branch nodes in O(depth) time, isolated behind one wrapper function
(`nt::app::detail::walkEqualSizeFlexVectorDiff` in `DocumentDiff.h`) at the
pinned `immer` tag `v0.9.1`. A contract test (`pinnedImmerFlexVectorImplContract`
in `tst_document_diff`) asserts the `rrbtree` layout, member types, node
accessors (`relaxed()`, `inner()`, `leaf()`, `tail_offset()`) and relaxed/regular
pruning behavior so any upstream layout or API break fails immediately.

Reason: immer's public `for_each_chunk` visits every leaf chunk in O(N), which
fails the D7 scaling requirement that chunk visits depend on tree depth rather
than list length (100 vs 4,096 notes).

### D25: `List<MidiNote>` uses the immer default leaf size

`List<MidiNote>` keeps immer's default leaf size (`immer::default_bits_leaf<MidiNote>`,
which selects `BL=1` = 2 notes/leaf at `sizeof(MidiNote) = 128 B`). A custom
leaf size will be introduced only if a measurement shows a need.

Reason: the leaf-size sweep shows `BL=1` (default) achieves 559 KB build size
and 1,080 B/edit, balancing memory footprint and per-edit copy cost without
special-casing `MidiNote` in the generator.

### D26: Seldom-written fields of a clip, a note and the root share one cold part

`INLINE_FIELDS` in the generator names the inline fields of `TimelineClip`,
`MidiNote` and `TimelineSequenceResponse`. Each other field of these structs
moves to a generated `<Name>Cold` struct. The parent holds it in one
`ColdPart<<Name>Cold> cold_` member:

- A read of a cold field calls its getter, for example `clip.prompt()`.
- A write uses `clip.editCold([&](auto& cold) { cold.prompt = value; })`.
  `editCold` calls the move overload of `immer::box::update`, which writes in
  place when this node holds the only reference and copies the part first when
  another node shares it. Put all cold writes of one edit in one call: each
  call after the first moves the whole part out of its box and back.
- `fromJson` fills a local cold part and installs it once.
- The part is absent while every cold field holds its default. An absent part
  reads `<Name>Cold::empty()`, an immutable value, so a clip or a note with no
  cold key allocates no part.
- `ColdPart::operator==` compares by address first and then by value, so an
  absent part equals a part that holds only defaults.
- `withX`, `xOr`, `has`, `fromJson`, `toJson` and the getter check keep their
  signatures. A required cold field keeps its `omittedFields_` bit.

The inline fields are the fields that a gesture or a frequent edit writes:
start, duration, track, trim, gain, fades, opacity, transform, notes,
controller lanes, effects, animations, parameter curves and audio effects for
a clip, the pitch, timing and velocity of a note, and the rows, markers and
master channel of the root. A keyframe drag writes `animations` or
`paramCurves`, and an effect parameter drag writes `effects` or
`audioEffects`, on each step. In the cold part, each step would copy the
whole part. Takes (`versions`), `timeRemap`, `transitionIn`, `reframe` and
`trackBinding` are cold.

An inline field is a public data member, and a cold field has a getter of the
same name. C++ does not allow a data member and a member function with one
name, so an inline field has no getter. A move between the two parts changes
the reads of that field. Unknown keys and the omitted bits stay inline, so `extras` keeps its
D2 meaning.

Reason: an edit copies the struct that it changes, and each undo step keeps
the copy (D4). Before this decision a clip move kept a 2,288 B clip and a
656 B root. An edit of a cold field copies the inline part and the cold part,
which costs about the old struct size. An edit of an inline field copies only
the inline part.

Measured on arm64 macOS:

| Measurement | Before | After |
|---|---:|---:|
| `sizeof(TimelineClip)` / `TimelineClipCold` | 2,288 / – | 464 / 1,840 |
| `sizeof(MidiNote)` / `MidiNoteCold` | 128 / – | 88 / 56 |
| `sizeof(Document)` / `TimelineSequenceResponseCold` | 656 / – | 144 / 528 |
| `bytesKeptPerUndoStep`: `model_change`, `agent` | 3,488 | 1,152 |
| `bytesKeptPerUndoStep`: `clip_drag` | 6,048 | 1,888 |
| `bytesKeptPerUndoStep`: `note_patch`, `agent_note_patch`, `undo_redo` | 4,288 | 1,872 |
| `bytesKeptPerUndoStep`: `note_drag` | 7,360 | 3,984 |
| Stress load (R9): time, live, heap, `operator new` peak | 20 ms, 8.31 MB, 11.50 MB, 10.03 MB | 19 ms, 7.53 MB, 10.19 MB, 9.26 MB |
| 100 mixed stress edits (Q10) | 366,240 B | 165,920 B |

The note scenarios keep four inner nodes at 272 B each (1,088 B), which the
tree depth sets, not the struct sizes.

`tst_timeline_codegen` locks the sizes with a `static_assert`, and
`retainedTreeBytes` in `TimelineModel.cpp` adds the size of each cold part
that an undo step copied.

## Data layout

The generator writes the document types into namespace `nt::schema`. The root
type is `TimelineSequenceResponse`, because the model document carries `id`,
`projectId`, `name` and the size fields. This example shows the shape, not the
full field list.

```cpp
namespace nt::schema {

struct MidiNote {                      // plain value, stored inline in a leaf
    QString id{};
    int64_t pitch{};
    int64_t velocity{};
    int64_t startTick{};
    int64_t durationTick{};
    std::optional<MidiNoteExpression> expression{};
    QJsonObject extras;
    std::bitset<5> omittedFields_{};
    bool operator==(const MidiNote&) const = default;
};

struct TimelineClip {
    QString id{};
    QString trackId{};
    double startMs{};
    double durationMs{};
    std::optional<QString> currentAssetId{};
    std::optional<std::vector<QString>> referenceImageIds{};  // scalars
    std::optional<List<ClipEffect>> effects{};
    std::optional<List<MidiNote>> notes{};
    QJsonObject extras;
    std::bitset<10> omittedFields_{};
    bool operator==(const TimelineClip&) const = default;
};

struct TimelineTrack {
    QString id{};
    QString name{};
    TimelineTrackType type{};
    std::optional<List<AutomationLane>> automation{};
    QJsonObject extras;
    std::bitset<6> omittedFields_{};
    bool operator==(const TimelineTrack&) const = default;
};

struct TimelineSequenceResponse {
    QString id{};
    QString name{};
    double fps{};
    Rows<TimelineTrack> tracks{};
    Rows<TimelineClip> clips{};
    List<TimelineMarker> markers{};
    QJsonObject extras;
    std::bitset<12> omittedFields_{};
    bool operator==(const TimelineSequenceResponse&) const = default;
};

using Document = TimelineSequenceResponse;

// Shared: the UI thread, the save worker and the undo history hold one root.
using Root = std::shared_ptr<const Document>;

}  // namespace nt::schema
```

Layout rules:

- A clip and a track are boxed. The address of the boxed value
  (`&box.get()`) is the identity of the row for D5.
- A note is a value in the leaf. A box for each note adds one allocation for
  each note. The walk compares notes by value inside a changed leaf only.
- Runtime data is not in the tree (D13).
- `TimelineClip`, `MidiNote` and the root keep their seldom-written fields in
  a shared `<Name>Cold` part (D26). The example above shows the fields before
  that split.

## Generated code

This section specifies the output of
[generate-timeline-cpp.ts](../../../packages/protocol/scripts/generate-timeline-cpp.ts)
after step 2, and the change from the output of today.

### Memory policy and aliases

The header gets these includes and aliases after the `Nullable` template:

```cpp
#include <immer/box.hpp>
#include <immer/flex_vector.hpp>
#include <immer/heap/cpp_heap.hpp>
#include <immer/heap/heap_policy.hpp>
#include <immer/memory_policy.hpp>
#include <immer/refcount/refcount_policy.hpp>

// Plain heap, atomic reference counts, no transience across threads.
using Memory = immer::memory_policy<
    immer::heap_policy<immer::cpp_heap>,
    immer::refcount_policy,
    immer::spinlock_policy>;

template <typename T> using Box = immer::box<T, Memory>;
template <typename T> using List = immer::flex_vector<T, Memory>;
template <typename T> using Rows = immer::flex_vector<Box<T>, Memory>;
```

Reasons for the policy:

- `heap_policy<cpp_heap>` sends each node to `operator new`. The default
  policy of immer keeps freed nodes in a free list. A free list is static
  mutable state ([native rule 14](../../AGENTS.md#lifetime)), and it hides a
  use after free from AddressSanitizer
  ([native rule 15](../../AGENTS.md#verification)).
- `refcount_policy` is the atomic count that D8 needs.
- The policy has no transience policy argument, so it uses the default,
  `no_transience_policy`. A transient then copies each node that it changes.
  This choice keeps a transient safe if a later change moves one off the UI
  thread by mistake.

The branch size stays at the immer default. The leaf size of `List<MidiNote>`
starts at the immer default. Step 2 measures leaf sizes of 2, 4, 8 and 16
notes and fixes the value in the generator.

### Type mapping

| Schema construct | Output of today | Output after step 2 |
|---|---|---|
| `tracks`, `clips` on a root type | `std::shared_ptr<const std::vector<T>>` | `Rows<T>` |
| `notes` on `TimelineClip` | `std::optional<std::shared_ptr<const std::vector<MidiNote>>>` | `std::optional<List<MidiNote>>` |
| An array of a struct or a variant | `std::vector<T>` | `List<T>` |
| An array of a scalar, an enum, a tuple or `QJsonValue` | `std::vector<T>` | No change |
| An optional or nullable array | `std::optional<…>` around the array type | `std::optional<…>` around the new array type |
| A string with a limit of 65,536 characters or more | `QString` | `Box<QString>` |
| A self-recursive struct field | `std::shared_ptr<const T>` | No change. The schema has none now. |
| An optional or nullable struct or variant field | `std::optional<T>` / `std::optional<Nullable<T>>` | `std::optional<Box<T>>` / `std::optional<Nullable<Box<T>>>` (D23) |
| A required non-nullable object field, union, record, `z.json()` | Inline struct, `std::variant`, `QJsonValue` | No change |

An `std::optional` around a list stays, because an omitted key and an empty
array are different documents.

An optional or nullable sub-object or variant is boxed in `Box<T>` (D23) so
disengaged fields pay only pointer size and engaged sub-objects share across
edits. Required non-nullable sub-objects stay inline in their parent.

### `extras` and `omittedFields_`

Both members stay in each generated struct, with no change to their meaning:

- `extras` holds each key that the schema does not name, and each known key
  that has a wrong JSON type. `QJsonObject` shares its data between copies,
  so a struct copy does not copy the keys.
- `omittedFields_` has one bit for each non-optional field. A set bit means
  that the input had no such key, and `toJson` then writes no such key.
  `fromJson` sets all bits and clears the bit of each key that it reads. A
  struct that C++ code constructs has all bits clear, so `toJson` writes each
  non-optional field.
- An edit that assigns a non-optional field must clear its bit. The generator
  writes one setter for each non-optional field, `with<Field>(value)`, that
  returns a copy with the field set and the bit clear. Edits use the setter.
  A direct assignment is correct only for an optional field.
- Both members take part in `operator==`. Two nodes that differ only in an
  unknown key are different nodes.

A struct inside a `Box` or a `List` leaf is one allocation with its `extras`
and its bits. There is no side table.

### Changes to the generator

1. Delete `SHARED_COLLECTION_FIELDS`, `WalkOptions.sharedCollectionFields`,
   `FieldDecl.sharedCollection` and the `shared` flag of the array `TypeIR`.
2. Add `container: "rows" | "list" | "vector"` to the array `TypeIR`.
   `walkType` sets it with the D15 rule. `rows` applies to the keys `tracks`
   and `clips` of a struct that `getTimelineRootSchemas` lists.
3. `cppTypeOf` returns `Rows<T>`, `List<T>` or `std::vector<T>`.
4. `emitStructHeader` writes `{}` as the initial value of each container. It
   no longer writes `std::make_shared`. It writes
   `bool operator==(const T&) const = default;` and the setters.
5. `emitFromJsonValueExpr` fills an `std::vector` with `reserve` and
   `push_back`, then makes the immer value from the iterator range:
   `List<T>(v.begin(), v.end())`. For `rows`, each element is `Box<T>(…)`.
6. `emitToJsonValueExpr` reads each container with a range `for` loop. For
   `rows` it calls `item.get().toJson()`.
7. `formatDefaultExpr` writes an immer value for an array default.
8. The string `TypeIR` gets `boxed: boolean`. `walkType` sets it from the
   `max_length` check of the string. `fromJson` writes `Box<QString>(…)`, and
   `toJson` reads `.get()`. The setter of a boxed field keeps the old box
   when the content is equal (D18).
9. The manifest writer keeps the `client` field of each entry (D16) and
   fails when an entry has none.
10. `emitFromJsonValueExpr` writes no `trimmed()` call. The `trim` flag of
    the string `TypeIR` no longer changes the decode (D1).

### Changes to the checked-in files

- `TimelineSchema.h`: the five `std::shared_ptr<const std::vector<…>>` fields,
  each `std::vector` of a struct or a variant, and the three plugin `state`
  fields change type. Each struct
  gets `operator==` and its setters. The file gets the immer includes and the
  aliases.
- `TimelineSchema.cpp`: only the array branches of `fromJson` and `toJson`
  change.
- `skipped-refinements.json`: each entry gets `client`.
- `timeline-cpp-codegen.test.ts`: the assertion on `shared_ptr` collections
  becomes an assertion on `Rows`, `List` and `std::vector` for one field of
  each kind.
- `tst_timeline_codegen` and each target that compiles `TimelineSchema.cpp`
  link the `immer` interface target from `native/cmake/Immer.cmake` (D12).

## Edit API

An edit is a function from a root and a payload to a new root.

```cpp
namespace nt::app {

struct EditResult {
    schema::Root root;        // null: the edit does not apply
    QString error;
};

using Edit = std::function<EditResult(const schema::Root&, const QJsonObject& payload)>;

}  // namespace nt::app
```

Path-copy helpers keep an edit short. Each helper copies the nodes on the path
and shares all others.

```cpp
// Returns a root where the clip with `id` is replaced by fn(clip).
schema::Root updateClip(const schema::Root& root, const QString& id,
                        const std::function<schema::Clip(schema::Clip)>& fn);

// Example: move one note.
auto next = updateClip(root, clipId, [&](schema::Clip clip) {
    clip.notes = clip.notes.update(index, [&](schema::Note note) {
        note.startMs = startMs;
        return note;
    });
    return clip;
});
```

`TimelineModel::applyEdit(name, payload)` does these steps:

1. Find the edit in the registry.
2. Run the edit on the current root.
3. Stop when the result is null or the same pointer as the current root.
4. Emit `beforeCommand`. A listener can install a root or push its own
   command here. If the root changed, run the edit again on the new root.
5. Push a `DocumentCommand` with the two roots. Its `redo()` installs the new
   root.
6. Run the D5 walk between the installed root and the previous root, and emit
   `changed(ChangeSet)`.

The install step is the same for an edit, an undo, a redo, a settlement and an
adopted external change.

`applyEdit` keeps a second overload that takes the edit function from the
caller. An asynchronous edit uses it (D21).

`applyEdit` no longer validates by a parse. A typed edit cannot produce a tree
that the schema types reject. The semantic checks that the parser does now
become the typed `validate` function of D16, which runs on the changed paths
between step 3 and step 4.

### JSON edits during the migration

The registry holds many edits with the signature
`QJsonObject(QJsonObject raw, const QJsonObject& payload)`. An adapter keeps
them in service until each one is ported:

1. `toJson(root)`.
2. Run the JSON edit.
3. `fromJson` the result.
4. `reconcile(oldRoot, freshRoot)`.

`reconcile` walks the two trees and returns a root that uses the old node at
each place where the old node and the fresh node are equal. It pairs rows and
list elements by `id` and compares them with the generated `operator==`.
Without it, a JSON edit gives a tree that shares nothing, and D4 and D5 lose
their value.

The adapter costs a full serialization and a full parse for each edit. It is a
migration tool. A counter reports each use, and step 3 ends when the counter
is zero for all registered edits.

## Sync, settlement and agent commands

### Settlement

`settleCommand(token, document)` receives the document that the server
resolved for a command. It keeps the order and each check of the code of
today:

1. Find the command with the token. Stop with `false` if it is not the last
   entry of the stack. The token is then stale.
2. `fromJson` the server document and run `validate`. Stop on an error.
3. If the command is at the undo cursor, emit `beforeCommand`.
4. Check again that the command is the last entry. A listener can push its
   running edit in `beforeCommand`, and the token is then stale. Stop with
   `false`.
5. If a listener changed the root in `beforeCommand`, apply the settlement
   rebase (D20) to move the settled document onto the current root.
6. `reconcile` the result with the `after` root of the command.
7. Replace the `after` root of the command.
8. If the command is at the undo cursor, install the root and emit
   `commandSettled`.

A command that the user already undid is not at the cursor. Its settlement
changes the redo history only: steps 3 to 5 and step 8 do not run, and the
installed root stays.

`settleDocument` follows steps 2, 3, 5, 6 and 8 with no command.

### Rebase

Two functions rebase JSON documents now, each with its own policy (D20):

- `nt::motion::rebaseDocumentDelta` in
  [ClipDelta.cpp](../src/motion/gesture/ClipDelta.cpp) for a settlement.
- `rebaseHistoryDocument` in
  [TimelineMerge.cpp](../src/server/sync/TimelineMerge.cpp) for an adopted
  external change. `rebaseHistory` calls it for both roots of every command.

Both stay on JSON through the root migration. The adapter for each is
`toJson`, rebase, `fromJson`, `reconcile`.

After the root migration, each function gets a typed port with the same
policy:

```cpp
// Settlement: patches fields recursively.
schema::Root rebaseSettlement(const schema::Root& base,
                              const schema::Root& before, const schema::Root& after);

// History: pairs rows by id, replaces each other top-level value in full.
schema::Root rebaseHistoryRoot(const schema::Root& snapshot,
                               const schema::Root& before, const schema::Root& after);
```

Each port uses the D5 walk between `before` and `after` to find the changed
units and applies them with the path-copy helpers. A history root that the
delta does not touch keeps its pointer.

Each port ships only after a test proves that it gives the same document as
its JSON function. The fixtures include one case that separates the two
policies: the local edit and the remote edit change different sibling keys of
the same top-level object. The settlement port keeps both keys. The history
port gives the result of `rebaseHistoryDocument`. The JSON function is
deleted only after its port passes.

### Merge

`mergeTimelineDocuments` works on a projected merge document that follows the
web implementation. It stays on JSON. Sync is a boundary (D9), and a typed
port has no performance value because a merge runs once for each external
change. `mergeDocumentOf` reads the root through `toJson`. The merged result
enters the model through `fromJson` and `reconcile`.

### Autosave and cloud save

[AutosaveController.cpp](../src/server/AutosaveController.cpp) builds
`saveContent(raw)` on the UI thread.
[CloudTimelineSaver.cpp](../src/account/CloudTimelineSaver.cpp) serializes
`cloudDraft(snapshot->raw)` on a worker with `SnapshotJsonCache`.

Both change to the same shape: capture the root on the UI thread, then run
`toJson` and the byte encoding on the worker. `SnapshotJsonCache` changes its
key from a `QJsonValue` comparison to the node address. It keeps the root that
it encoded last, so an address in the cache always refers to a live node. The
encoder writes the cached bytes for a node with a known address and encodes
only the new nodes.

`documentForSave`, `cloudDraft` and `withDraft` select top-level fields. They
become typed projections of the root.

The clean state follows D22. `AutosaveController` now holds `m_ackContent`,
the JSON content that it sent, and `dirty()` compares it with the current
content. The typed controller holds these roots:

- `m_committedRoot`: the root of the last committed edit.
- `m_ackRoot`: the root that the server acknowledged.

Rules:

1. A save request captures the current root. The request holds this root
   until its result arrives.
2. The result handler sets `m_ackRoot` to the captured root of the request.
   It does not read the current root for this purpose.
3. `dirty()` compares the save projection of the current root with the save
   projection of `m_ackRoot`. Equal pointers give the answer with no field
   comparison.
4. `syncClean` calls `setClean` or `resetClean` on the undo stack from
   `dirty()`, as it does now.
5. If the current root differs from the captured root when the result
   arrives, the document stays dirty and the controller schedules the next
   save.

An undo to the acknowledged root gives a clean document, because the
installed root is the `m_ackRoot` pointer.

### Agent commands

An agent command calls `applyEdit(name, payload)` with a JSON payload. The
payload stays JSON (D9). Each edit decodes its payload once at entry, with a
generated payload struct where the schema has one. The agent path and the UI
path run the same edit function, so each headless tool keeps parity with its
UI gesture.

### Asynchronous plugin edits

A plugin tool does not use the registry (D21). The flow in
[AssistantCommands.cpp](../src/aiassist/AssistantCommands.cpp) is:

1. On the UI thread, refuse a tool that changes the document during a
   gesture, a trim, a take recording or in a read-only timeline.
2. Capture the document.
3. On a worker, call `runPluginTool` with the captured document and the
   shared host client.
4. On the UI thread, refuse the reply if the document differs from the
   captured document, or if one of the states of item 1 is active now.
5. Apply the reply document with an edit lambda as the edit `Edit plugin`.

The typed port keeps each item:

- The capture is the root pointer. The worker calls `toJson` on it (D8).
- The comparison in item 4 is a pointer comparison of the current root and
  the captured root. An undo to the captured root passes, as it does now.
- The edit lambda is a typed `Edit` that is not in the registry. It does
  `fromJson` on the reply document, then `reconcile` with the current root.
  `applyEdit` keeps its overload for an edit function that the caller gives.
- The checks of item 1 run again in item 4, with the editor state of that
  time.

The host has a second conflict rule in
[VstHostClient.cpp](../src/audio/vst/VstHostClient.cpp). For a plugin with an
open editor, `sendAssistantRequest` reads the live editor state first and
runs the request on a temporary instance with that state. It records the
captured state and the result state in `m_assistantEdits`. The later
`setState` request sends the captured state as `expectedState`, so the host
adopts the result only if the live editor did not change. The state strings
cross the process boundary, so this comparison stays a content comparison.
The port does not replace it with a `Box<QString>` address.

## QML models

The models receive `changed(ChangeSet)` as they do now. The content of
`ChangeSet` stays: clip ids with changed fields, track ids with changed
fields, marker ids, note ranges, document fields and the structural flags. The
source of the document content changes from JSON comparison to the D5 walk.
The runtime marks of D19 are added to the same `ChangeSet`.

The walk, from the root down:

1. Compare each scalar field of `Timeline` by value. Add the changed names to
   `documentFields`.
2. Compare `tracks` box by box. A different `&box.get()` address at the same
   id is a changed track. Compare its fields to get the roles. A different id
   sequence
   sets `tracksStructural`.
3. Compare `clips`. Equal container identity means no clip changed. If not,
   compare the leaves. A leaf at the same address and offset is unchanged. In
   a changed leaf, compare the box addresses.
4. For a changed clip, compare the fields. Compare `notes` by the same leaf
   method and record the changed index ranges in `noteRanges`.

Consumers:

- `TrackListModel` stops the comparison of `raw` objects in `rebind`. It maps
  each changed track id to its row and emits `dataChanged` with the roles from
  the `ChangeSet`.
- `LaneClipModel` keeps its row list for one track. It maps each changed clip
  id to a row and emits `dataChanged` with the changed roles. A structural
  change still goes through the insert, remove and move path. `updatePool`
  stops the comparison of `raw`. It keeps the comparison of `mediaPath` and
  `audioPath` and the `restacked` set, because a node address does not show
  these changes (D19).
- The piano roll (`PianoRollController`, `MidiNotes`) reads `noteRanges` and
  updates only these rows. It reads `Note` values from the `flex_vector`
  directly. The `notes` JSON array and the separate
  `std::shared_ptr<const std::vector<MidiNote>>` copy are deleted.
- A QML read of a clip (`clipAt`, `effectClips`, the inspector) converts typed
  fields to `QVariant` on request. These reads are the instrumented UI crossings
  that the measurement counts (`crossings` / `payloadBytes`).

`clipTouched`, `trackTouched` and `takesRevision` get their answer from the
last `ChangeSet`.

## Measurement plan

The gate is [ui-120hz.json](../budgets/ui-120hz.json), checked by
`tst_timeline_perf` as [the measurement README](../tests/measure/README.md)
describes. Each migration step records the counters before and after. A step
lowers the budget of each counter that it improves, so a later change cannot
bring the cost back.

| Scenario | Counter | Expected change |
|---|---|---|
| `note_patch`, `agent_note_patch` | `bytesKeptPerUndoStep` | Falls from the size of the note list to the size of one copied path. |
| `note_patch`, `agent_note_patch` | `snapshotClipsKeptPerUndoStep` | Falls to zero. The compact snapshot is deleted. |
| `note_patch` | `payloadBytes` | Falls. The piano roll receives ranges, not the note list. |
| `clip_drag` | `jsonParses` | Falls to zero after the drag edits are typed. |
| `clip_drag` | `bytesKeptPerUndoStep` | Falls to one clip and its path after the merge. |
| `clip_drag` | `dataChangedRows` | Does not rise. |
| `model_change`, `agent` | `jsonParses` | Falls to zero when the adapter is no longer in use. |
| `model_change`, `agent` | `bytesKeptPerUndoStep` | Falls to the size of the changed entities. |
| `model_change` | `dataChangedRows` | Stays equal. A difference is a defect in the walk. |
| `undo_redo` | `bytesKeptPerUndoStep`, `payloadBytes` | Fall as in `note_patch`. |
| `undo_redo` | `listenersCalled` | Does not rise. |
| `playback`, `scroll`, `zoom` | all | Stay equal. |

New measurements:

- `bytesKeptPerUndoStep` changes its definition to the D7 allocation
  measurement: the rise of the live bytes for one undo step, from the
  counting allocator. The old definition counts serialized JSON. Record both
  for one step of the migration so the numbers can be compared.
- A counter for the nodes that one edit copies and for the chunks that the D5
  walk visits (D7). The test asserts an upper limit that depends on the tree
  depth, not on the list length.
- The live bytes of the stress history, against the targets of D18. This
  number does not gate CI. It is the input for Q10.
- A counter for uses of the JSON edit adapter.
- A timing of `toJson` on the worker for the stress document, with and without
  the address cache. Times do not gate CI.

### Step 2 prototype measurements (immer v0.9.1, arm64 macOS, after D23–D25)

Measured by `tst_document_diff` with a counting global `operator new` (D7) and
`malloc_zone_statistics` on the stress document (`StressDocument.h`: 64 tracks,
2,000 clips, 20,000 notes, 500 markers) and a 2,000-clip / 4,096-note prototype
after boxing optional sub-objects (`sizeof(TimelineClip)=2,288 B`,
`sizeof(TimelineTrack)=336 B`, `sizeof(MidiNote)=128 B`, `sizeof(Document)=656 B`):

| Measurement | Result | Notes / target |
|---|---|---|
| Single note edit (2,000 clips, 4,096 notes) | 9 allocs, 4,864 B live | 2 chunks visited (1 clip leaf + 1 note leaf), 5 inner nodes, 2 notes compared (`BL=1`). |
| Chunk scaling (100 vs 4,096 notes, D7) | 1 chunk (2 inner) vs 1 chunk (3 inner) | Uses D24 `walkEqualSizeFlexVectorDiff` wrapper behind pinned `flex_vector::impl()`. |
| 100 mixed stress edits history (Q10) | 366,240 B live (3,662 B/step), 417,280 B heap | Well below D18 256 MB target (Q10: no custom history class needed). |
| 100 note edits with 16 MB plugin state (D18) | 432,000 B live, 492,800 B heap | `Box<QString>` address shared across all 100 roots; **passes < 1 MB target**. |
| 10 full 16 MB plugin state edits (D18) | 160,081,952 B heap (10,072 B `operator new`) | Below 256 MB target. |
| Stress document load (R9, from JSON bytes) | Legacy: 26 ms, 21.48 MB heap (retains `raw`). Typed: 19 ms, 11.51 MB heap (8.31 MB `operator new`). | Load time -27%, retained heap **-46.4%** (passes R9 +10% gate). |

`List<MidiNote>` leaf size sweep (4,096 notes, `sizeof(MidiNote) = 128 B`; immer default selects `BL=1` = 2 notes/leaf, D25):

| `BL` (leaf size) | Build bytes (allocs) | 1-edit bytes (allocs) | 100-edits bytes (avg/edit) |
|---|---|---|---|
| `BL=0` (1) | 593,232 B (4,229) | 952 B (4) | 95,200 B (952 B) |
| `BL=1` (2, default) | 558,896 B (2,115) | 1,080 B (4) | 108,000 B (1,080 B) |
| `BL=2` (4) | 541,456 B (1,057) | 1,064 B (3) | 106,400 B (1,064 B) |
| `BL=3` (8) | 533,008 B (529) | 1,576 B (3) | 157,600 B (1,576 B) |
| `BL=4` (16) | 528,784 B (265) | 2,600 B (3) | 260,000 B (2,600 B) |
| `BL=5` (32) | 526,672 B (133) | 4,648 B (3) | 464,800 B (4,648 B) |

`tst_timeline_perf` before (HEAD) vs after (Step 2) (`crossings` and `payloadBytes` count instrumented UI crossings; `listenersCalled` exceeds `ui-120hz.json` ceilings pre-existing at HEAD):

| Scenario | Metric | Before (HEAD) | After (Step 2) | Budget (`ui-120hz.json`) |
|---|---|---:|---:|---:|
| `note_patch` | `bytesKeptPerUndoStep` | 372,956 | **4,288** | 4,288 (was 372,956) |
| `note_patch` | `snapshotClipsKeptPerUndoStep` | 2 | **0** | 0 (was 2) |
| `note_patch` | `jsonParses` / `payloadBytes` / `dataChangedRows` | 0 / 0 / 0 | **0 / 0 / 0** | 0 / 0 / 0 (payload was 7,345,280) |
| `note_patch` | `listenersCalled` | 15,480 | 15,480 | 14,280 (pre-existing) |
| `clip_drag` | `bytesKeptPerUndoStep` | 6,313 | **6,048** | 6,048 (was 6,313) |
| `clip_drag` | `jsonParses` / `payloadBytes` / `dataChangedRows` | 11 / 313,188 / 50 | **0 / 313,188 / 50** | 0 / 313,188 / 50 (parses was 11) |
| `clip_drag` | `listenersCalled` | 3,668 | 3,668 | 3,328 (pre-existing) |
| `model_change` | `bytesKeptPerUndoStep` | 372,874 | **3,488** | 3,488 (was 372,874) |
| `model_change` | `jsonParses` / `payloadBytes` / `dataChangedRows` | 32 / 823,221 / 24 | **8 / 823,221 / 24** | 8 / 823,221 / 24 (parses was 32) |
| `model_change` | `listenersCalled` | 15,424 | 15,900 | 14,752 (pre-existing; +476 from marker edits now emitting `ChangeSet`) |
| `undo_redo` | `bytesKeptPerUndoStep` | 372,956 | **4,288** | 4,288 (was 372,956) |
| `undo_redo` | `snapshotClipsKeptPerUndoStep` | 2 | **0** | 0 (was 2) |
| `undo_redo` | `jsonParses` / `payloadBytes` / `dataChangedRows` | 0 / 0 / 0 | **0 / 0 / 0** | 0 / 0 / 0 (payload was 22,035,838) |
| `undo_redo` | `listenersCalled` | 43,720 | 43,720 | 40,120 (pre-existing) |
| `agent_note_patch` | `bytesKeptPerUndoStep` / `snapshotClips` / `payloadBytes` | 372,956 / 2 / 0 | **4,288 / 0 / 0** | 4,288 / 0 / 0 |
| `note_drag` | `bytesKeptPerUndoStep` / `snapshotClips` | 372,896 / 2 | **7,360 / 0** | 7,360 / 0 |
| `agent` | `bytesKeptPerUndoStep` / `jsonParses` / `dataChangedRows` | 372,874 / 32 / 24 | **3,760 / 24 / 24** | 3,760 / 24 / 24 |
| `playback`, `scroll`, `zoom` | all | 0 / 0 / 0 | **unchanged** | pass |

### Step 3 measurements (sub-steps 3.1 to 3.3)

`tst_timeline_perf` before step 3 (commit `ce25e455a5`) and after sub-step 3.3.
The budgets in `ui-120hz.json` do not change. Sub-step 3.6 lowers them. Each
of the six scenarios fails only its `listenersCalled` budget, before and
after. No other counter rises.

| Scenario | `bytesKeptPerUndoStep` | `snapshotClipsKeptPerUndoStep` | `jsonParses` before / after | `payloadBytes` | `dataChangedRows` | `listenersCalled` |
|---|---:|---:|---:|---:|---:|---:|
| `note_patch` | 4,288 | 0 | 0 / 0 | 0 | 0 | 15,480 |
| `clip_drag` | 6,048 | 0 | 0 / 0 | 313,188 | 50 | 3,668 |
| `model_change` | 3,488 | 0 | 8 / **0** | 823,221 | 24 | 15,900 |
| `undo_redo` | 4,288 | 0 | 0 / 0 | 0 | 0 | 43,720 |
| `agent` | 3,760 | 0 | 24 / **16** | 823,914 | 24 | 15,900 |
| `agent_note_patch` | 4,288 | 0 | 0 / 0 | 0 | 0 | 15,480 |

The `jsonParses` drop comes from the typed `setTrack*` and `markers.*` edits.
The 16 parses that stay in `agent` come from the music `move_clip` edit,
which still runs through the JSON adapter.

The cloud save encodes the stress document on the worker in 41.5 ms without
the address cache and in 0.40 ms with it after one clip move, which encodes
1 to 9 entities again (`cloudSaverSnapshotHandoffMeasurement`).

The JSON adapter wraps 188 of 213 registered edits after sub-step 3.3
(`jsonEditAdapterRatchet` in `tst_assistantcommands`). The test fails when
the count rises.

## Test plan

Round trip:

- For each timeline fixture in the repository, `toJson(fromJson(x))` equals
  `x` as a JSON value. The fixtures include documents with unknown keys at
  each object level.
- A property test adds a random unknown key to a random object and checks that
  the key survives.
- A document that the Zod schema accepts loads in C++. A TypeScript test
  writes the fixtures through the schema, so the defaults agree.
- The generator test fails on `.transform`, `.preprocess` and an unknown def
  kind without `.meta({cpp})`. It checks that the manifest lists each skipped
  `.refine`.
- `npm run generate:timeline-cpp:check` fails after a deliberate schema
  change, and passes after the change is reverted.
- The generator test checks one field of each container kind (D15). It fails
  for a manifest entry with no `client` field (D16).
- An effect and a transition with a known `type` parse to the known struct. An
  unknown `type` parses to the forward struct and survives a round trip.
- A struct that C++ code constructs writes each non-optional field. A struct
  from a document with an omitted key writes no such key, also after an edit
  of another field with a setter.
- Each `validate` rule rejects one fixture at load and one edit (D16).

Structural sharing:

- After an edit of one note, every other clip box has the same address in the
  old root and the new root. Every track box has the same address.
- After an edit of one note in a long list, the count of leaves with a new
  address has a fixed upper limit.
- After undo, the installed root is the `before` pointer of the command.
- `reconcile(a, fromJson(toJson(a)))` returns `a`.
- The D5 walk gives the same `ChangeSet` as the JSON comparison of today, for
  each edit in the stress workload. This test runs while both paths exist.
- A merged drag keeps the first `before` root and the last `after` root. The
  live bytes after the merge equal the live bytes of one edit from the first
  root to the last root.
- After an edit of one clip field, `markers`, `transcript` and each list of
  each other clip have the same identity in the old root and the new root.
- After 100 note edits on a track with a 16 MB plugin state, each root holds
  the same `Box<QString>` address. The live bytes rise by less than 1 MB.
- A setter call with equal content keeps the box address.
- A settlement with an equal state and equal analysis samples keeps both
  addresses (`reconcile`).
- The chunk count of the walk for one note edit has the same upper limit for
  a list of 100 notes and a list of 4,096 notes (D7).
- `DocumentIndex` keeps its instance after a note edit and builds again after
  a clip move (D13). `registerMedia` changes a path with no new root.

Decode:

- A string with spaces at its start and end, in a field with `.trim()` in the
  schema, has the same bytes after `toJson(fromJson(x))` (D1).
- An edit that writes this field stores the trimmed value.

Runtime invalidation (D19):

- `registerMedia` for one clip gives `dataChanged` for the row of this clip
  with the path roles, and the root pointer does not change.
- A move that restacks a neighbor gives `StackingIndexRole` for the neighbor
  row. The neighbor clip node has the same address before and after.

Settlement:

- A listener of `beforeCommand` pushes a command during `settleCommand`. The
  call returns `false`, the `after` root of the stale command does not
  change, and the pushed command stays on the stack.
- A settlement of a command that is undone changes its `after` root. The
  installed root stays, and no `commandSettled` signal occurs. A redo then
  installs the settled root.
- A token of a command that is not the last entry returns `false`.

Asynchronous plugin edits (D21):

- A document edit occurs between the capture and the reply. The reply is
  refused with the retry message, and the document keeps the edit.
- A gesture starts between the capture and the reply. The reply is refused.
- The state of a live plugin editor changes between the capture in
  `sendAssistantRequest` and the reply. The test pins the result of today:
  the `setState` request carries `expectedState`, and the host does not
  adopt the result over the newer editor state.

Save state (D22):

- An edit occurs while the worker encodes a save. After the acknowledgement,
  the document is dirty, the undo stack is not clean, and the next save is
  scheduled.
- An edit occurs after the request is sent and before the acknowledgement.
  The result is the same.
- With no edit, the acknowledgement makes the document clean. An undo and a
  redo back to the acknowledged root keep it clean.

Threads:

- A ThreadSanitizer test starts a worker that runs `toJson` on a captured root
  in a loop. The UI thread applies edits, undo and redo at the same time. The
  test passes with no report.
- The same test runs with a root that the history dropped while the worker
  holds it. The worker completes, and the nodes are released on the last
  owner.
- The existing cloud saver tests run under ThreadSanitizer with the typed
  snapshot.
- All new code passes the AddressSanitizer and UndefinedBehaviorSanitizer
  builds ([native rule 15](../../AGENTS.md#verification)).

Sync:

- `rebaseSettlement` gives the same document as `rebaseDocumentDelta`, and
  `rebaseHistoryRoot` gives the same document as `rebaseHistoryDocument`, on
  the `tst_sync` and `tst_syncmodel` fixtures.
- One fixture has a local edit and a remote edit of different sibling keys in
  the same top-level object. The two JSON functions give different documents
  for it, and each port equals its JSON function (D20).
- An undo after an adopted external change gives the same document as today.

## Risks

- **R1: The generated types and the hand-written types disagree.** The parser
  in `TimelineJson` applies defaults, legacy conversions
  (`normalizeMidiInstrument`) and path resolution that the schema does not
  describe. Mitigation: step 1 runs both parsers on each fixture and compares
  the fields. Each legacy conversion becomes a named `.meta({cpp})` function
  or a load-time step before `fromJson`.
- **R2: The server rules that the client skips cause a bad save.** A
  `.refine` that the client does not enforce lets an edit produce a document
  that the server rejects. Mitigation: the manifest names the client rule or
  the reason for `server-only` for each entry (D16). The save path already
  handles a server rejection.
- **R3: The leaf comparison is not exact after an insert.** An insert in a
  `flex_vector` shifts the elements after it, so leaves at the same offset
  differ. The walk then reports a long range. Mitigation: for a list with a
  different length, the walk aligns by id, or the edit helper records the
  inserted range. Measure `dataChangedRows` and the note range sizes for
  insert and delete.
- **R4: The immer interface for identity is not sufficient.** The walk needs
  container identity and leaf addresses. The planned calls are `identity()`
  on the container, `immer::for_each_chunk` for the leaf ranges, and
  `&box.get()` for a row. Mitigation: a prototype in step 2 proves the walk
  with these calls at the pinned tag before other code depends on it. The
  fallback is `operator==` on the container, which stops at a shared root, and
  a comparison by `id` below it.
- **R5: JSON edits destroy sharing.** An edit through the adapter gives a
  fresh tree. Mitigation: `reconcile` restores sharing. Its cost is a full
  walk, so the hot edits (note patch, clip drag, clip move) are ported first.
- **R6: The history memory is not bounded.** `QUndoStack` has no entry limit
  now, and step 2 adds no byte budget (D7). A long session with many blob
  edits can hold much memory. Mitigation: the roots share each unchanged
  node, so the history holds less than the two `raw` documents for each entry
  of today. Step 2 measures the live bytes against the targets of D18, and
  Q10 decides on a budget.
- **R7: `QUndoStack` cannot drop an entry by bytes.** Its limit is an entry
  count, and the limit can change only on an empty stack. This risk is
  accepted for the initial migration (D10). A budget needs a custom history
  class (Q10).
- **R8: Two document forms exist during the migration.** Code that reads
  `raw` and code that reads typed fields see different sources. Mitigation:
  from step 2, the typed tree is the authority and `raw` is a derived value
  that `toJson` fills on request. No code writes `raw`.
- **R9: Memory use rises for small documents.** A persistent vector has more
  overhead for each element than a flat array, and D15 uses it for small
  lists also. Mitigation: an empty list makes no allocation, and a list of
  scalars stays `std::vector`. Step 2 measures the resident size and the load
  time of the stress document before and after. If either rises by more than
  10 percent, D15 gets a third row: an array with a schema limit of 16 or
  fewer elements stays `std::vector`.
- **R10: A node holds a type that is not safe for concurrent reads.** A
  hand-written `.meta({cpp})` type with a mutable cache breaks D8.
  Mitigation: the ThreadSanitizer test covers each custom type, and a custom
  type must have no mutable member.
- **R11: A typed rebase applies the wrong policy.** The settlement and the
  history rebase differ for a changed top-level object (D20). Mitigation: two
  ports, both JSON functions in service through the root migration, and the
  sibling fixture.
- **R12: A settlement writes to a stale command.** A listener can push a
  command in `beforeCommand`. Mitigation: the settlement keeps both checks of
  the last entry, and a test pushes during the settlement.
- **R13: An asynchronous reply overwrites a newer edit.** The plugin tools do
  not use the registry, so a registry port does not reach them. Mitigation:
  the explicit port of D21 and its race tests.
- **R14: A late save result marks a newer edit as saved.** Mitigation: the
  result binds to its captured root (D22), with a test for an edit during the
  encoding and during the acknowledgement.
- **R15: A QML row shows old runtime data.** A node address does not change
  for a new media path or a new stacking index. Mitigation: D19 and its
  tests.
- **R16: A decode changes a value.** Mitigation: `fromJson` does no
  normalization (D1), and a round-trip test covers a string with spaces.

## Migration steps

Each step merges separately and leaves the editor in a working state.

1. **Generator and round trip.**
   1. Complete the generator and the manifest. Add `.meta({cpp})` to the
      schema where the generator stops.
   2. Check in the generated header and source. Add
      `npm run generate:timeline-cpp:check` to the checks.
   3. Add the round-trip tests and the comparison with the hand-written
      parser (R1).
   4. No production code reads the generated types in this step.
2. **immer and the typed root in `TimelineModel`.** Each sub-step is one
   commit that passes the native tests and the sanitizer builds.
   1. **Dependency.** Add `native/cmake/Immer.cmake` (D12) with an `immer`
      interface target. Link it to `tst_timeline_codegen` and to each target
      in `native/timeline` that compiles `TimelineSchema.cpp`. Do not link it
      to `timeline-player` (D11).
   2. **Generator.** Make the changes in
      [Generated code](#generated-code). Generate the files again. Update
      `timeline-cpp-codegen.test.ts`. `tst_timeline_codegen` must pass its
      round trip on all fixtures with no fixture change.
   3. **Walk prototype (R4).** Add `src/model/DocumentDiff.h` and `.cpp` with
      `ChangeSet diff(const schema::Root& before, const schema::Root& after)`.
      Add `tst_document_diff`. It builds a root with 2,000 clips and one clip
      with 4,096 notes. It asserts the row sharing, the note ranges for an
      update, an insert and an erase (R3), and the count of copied nodes. Stop
      here and report if the immer calls in R4 are not sufficient.
   4. **Helpers.** Add `src/model/DocumentEdit.h` and `.cpp` with
      `updateClip`, `updateTrack`, `insertClip`, `eraseClip`, `updateRoot`
      and `reconcile`. Add `src/model/DocumentIndex.h` and `.cpp` (D13). Add
      tests for each helper and for `reconcile(a, fromJson(toJson(a))) == a`
      by pointer.
   5. **Authority.** `TimelineModel` holds `schema::Root m_root`. Load calls
      `fromJson`, then the legacy steps of R1, then `validate` (D16).
      `mediaKey` reads the typed clip (D13). `timeline().raw`, `clip.raw` and
      `track.raw` become values that `toJson` fills on request, with a cache
      keyed by the node address (R8). `snapshot()` projects `m_root` into
      `nt::Timeline` (D11). No code writes `raw` after this sub-step.
   6. **Edit path.** Change the registry type to the typed `Edit`. Wrap each
      registered JSON edit in the adapter and count each use. Implement
      `applyEdit` as [Edit API](#edit-api) specifies, with `diff` as the only
      source of `ChangeSet`. Delete `differingKeys` and `recordNoteRanges`.
   7. **History.** `QUndoStack` stays (D10). `DocumentCommand` holds two
      roots (D4) and merges by `mergeId` (D6). Delete the note-only fast
      path, the compact snapshots and `m_rawStructureEpoch`. The `const_cast`
      sites stay. `settleCommand` and `settleDocument` follow
      [Settlement](#settlement) with the JSON rebase adapter. Add the
      settlement tests of the test plan.
   8. **Hot edits.** Port these edits from JSON to typed edits: the note
      edits in `MidiNotes.cpp`, and the clip move, drag and trim edits. Each
      ported edit keeps its registry name and its payload. Each one gets a
      test that compares its result with the JSON edit on the stress document
      before the JSON edit is deleted.
   9. **Models.** `TrackListModel` and `LaneClipModel` read the `ChangeSet`
      and stop the comparison of `raw`. `PianoRollController` and `MidiNotes`
      read `List<MidiNote>` and `noteRanges`. Delete the
      `std::shared_ptr<const std::vector<MidiNote>>` copy. Keep the runtime
      invalidation of D19 and add its tests.
   10. **Budgets.** Record the counters of
       [Measurement plan](#measurement-plan). Measure the leaf size for notes
       and the R9 limits. Lower the `note_patch`, `clip_drag` and `undo_redo`
       budgets in `ui-120hz.json`. Record the allocation measurement and the
       chunk benchmark of D7, and answer Q10 with the numbers.
3. **Sync, agents and the remaining code. Delete `raw`.**
   1. **Savers.** `AutosaveController` and `CloudTimelineSaver` capture
      `m_root` on the UI thread and call `toJson` on the worker.
      `SnapshotJsonCache` changes its key to the node address and holds the
      root that it encoded last. `documentForSave`, `cloudDraft` and
      `withDraft` become functions from `schema::Root` to `QJsonObject`.
      `AutosaveController` binds each result to its captured root (D22). The
      ThreadSanitizer tests and the save state tests of the test plan must
      pass.
   2. **Asynchronous plugin edits.** Port the plugin tool path in
      `AssistantCommands` as
      [Asynchronous plugin edits](#asynchronous-plugin-edits) specifies. Keep
      the `expectedState` protocol of `VstHostClient`. Add the race tests of
      the test plan before the change.
   3. **Remaining edits.** List the registered edits by the adapter counter
      from one run of the stress workload and the agent scenarios. Port them
      in this order, one edit family for each commit, with the comparison
      test of step 2.8. An agent command and its UI gesture share the edit, so
      one port serves both. Each edit that writes a field with `.trim()`
      trims the new value (D1).
   4. **Readers.** Find each read of `timeline().raw`, `clip.raw` and
      `track.raw` with a search of `native/timeline/src`. Change each one to
      typed fields. A read of a key that the schema does not name reads
      `extras`. A QML read converts typed fields to `QVariant` on request.
   5. **Deletion.** Delete the adapter and its counter, the `raw` members and
      their cache, and the JSON comparison helpers. `TimelineJson` keeps only
      the projection that `timeline-player` needs (D11). The search of step
      3.4 must return no result before this sub-step.
   6. **Budgets.** Lower the `model_change` and `agent` budgets. Delete the
      old definition of `bytesKeptPerUndoStep`.
   7. **Typed rebase.** This sub-step starts only after sub-step 5, when no
      `raw` root exists. Add `rebaseSettlement` and `rebaseHistoryRoot` (D20),
      one commit for each. Each commit adds the comparison test with its JSON
      function on the `tst_sync` and `tst_syncmodel` fixtures and the sibling
      fixture. Change `settleCommand` and `settleDocument` to
      `rebaseSettlement`, and `rebaseHistory` to `rebaseHistoryRoot`. Delete
      each JSON function only after its port passes.
      `mergeTimelineDocuments` stays on JSON (see [Merge](#merge)).

## Open questions

Q1 to Q10 are now resolved.

| Question | Decision |
|---|---|
| Q1: history class | D10. `QUndoStack` stays. |
| Q2: runtime data | D13 |
| Q3: player types | D11 |
| Q4: clip list layout | D14 |
| Q5: persistent lists | D15 |
| Q6: skipped `.refine` rules | D16 |
| Q7: note id type | D17 |
| Q8: undo budget | D18. The values are targets with no enforcement. |
| Q9: immer dependency | D12 |
| Q10: byte budget / custom history | **No custom history class needed.** Step 2 D7 measurements: 100 mixed stress edits retain 366,240 B live (417,280 B heap, 3,662 B/step); 100 note edits with 16 MB plugin state retain 432,000 B live (492,800 B heap, < 1 MB target); 10 full 16 MB plugin-state edits retain 160.1 MB heap (< 256 MB target). `QUndoStack` stays (D10). |
