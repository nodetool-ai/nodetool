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
- The model finds the changed rows by pointer comparison, with no JSON
  comparison.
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
| `.trim()` | `QString::trimmed` in `fromJson` |
| `z.json()` | `QJsonValue` |
| `.transform`, `.preprocess`, an unknown def kind | The generator stops, unless `.meta({cpp})` names a hand-written function. |
| An array | An immer container or `std::vector`, by the element type (D15) |

Reason for the stop: a silent skip of a transform changes the data that the
client reads. A stop makes the author decide. Reason for the manifest: a
reviewer can see which server rules the client does not enforce.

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

### D6: A drag is one undo entry

Each step of a drag commits a root. The steps fold into one entry with
`QUndoCommand::mergeWith`, as `commitEdit` does now with `mergeId` and
`continuation`. A multi-part edit uses a macro. The merged entry keeps the
first `before` and the last `after`.

Reason: the intermediate roots are released when the entry merges, so a long
drag holds no more memory than a single edit.

### D7: The undo budget counts the bytes that only one entry holds

The history has a byte budget. An entry costs the bytes that only this entry
holds: the nodes that are reachable from its roots and from no other root in
the history. A node that two entries share costs its bytes one time in the
total, not one time for each entry. The history drops the oldest entry when
the total exceeds the budget. It always keeps a minimum number of entries. D18
gives the two values.

Reason: an entry count does not bound memory. One entry can replace all clips
and another can change one number. A count of the full size of each root is
also wrong, because the roots share almost all nodes. The minimum count keeps
undo usable after one very large edit.

The sharing holds only when each large value is one shared node. These values
are nodes with an address:

- a row (`Box<T>` in `Rows<T>`)
- a list (`List<T>`), which includes the analysis samples
- a blob (`Box<QString>`), which includes each plugin state (D15)

The D5 walk gives the cost of an entry at commit time. The walk stops at each
pair of equal addresses, so it never counts a shared node. The cost is the sum
of these parts for the nodes in `after` that are not in `before`:

- `sizeof` of each copied struct, box, branch and leaf
- the buffer size of each new blob
- the serialized size of each changed `extras` object

The `before` root of an entry is the `after` root of the entry below it, so
the sum over the history counts each node one time. The cost of the oldest
entry also includes the nodes that only its `before` root holds.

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

### D10: A dedicated history class replaces `QUndoStack` (was Q1)

`TimelineModel` owns a small `QObject` history class with the properties and
signals that QML and C++ use today (`canUndo`, `canRedo`, `undoText`, `index`,
`count`, `clean`, `indexChanged`, `cleanChanged`, `setIndex`, `setClean`,
`resetClean`).

Reason: `QUndoStack` cannot drop entries by bytes (R7), forces three
`const_cast` workarounds (`TimelineModel.cpp`, `AssistantCommands.cpp`), and
has no macro callers in production.

### D11: `timeline-player` keeps `TimelineTypes.h` in step 2 (was Q3)

`TimelineModel::snapshot()` continues to project the typed root into
`nt::Timeline` for the player. A move of `timeline-player` to `nt::schema`
waits for a later step.

Reason: `check_dependencies.py` forbids `timeline-player` from links to
`native/timeline` or unlisted targets, and about twenty player files read
runtime fields from `TimelineTypes.h`.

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
address, so the D5 walk and the D7 cost see with one pointer comparison that a
state did not change.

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

### D18: The budget is 256 MB of unique bytes, with a floor of 10 entries (was Q8)

This decision follows the user: the history shares each unchanged object
between all entries, and the budget counts only the bytes that one entry
holds (D7).

The default byte budget is 256 MB. The history always keeps the 10 newest
entries. Both values are constants in the history class (D10).

Reason for the budget: a plugin state that did not change is the same
`Box<QString>` node in each root. It costs its bytes one time for the full
history. One state allows 8,000,000 characters (`VST_STATE_MAX_CHARS`), which
is 16 MB in a `QString`. A history of 1,000 note edits on a track with this
state holds 16 MB for the state and the copied paths of the edits. It does
not hold 16 GB.

Reason for the floor: only an entry that changes a blob adds the bytes of the
blob. 10 entries that each change one full-size state hold 160 MB, which
stays below the budget. A larger floor cannot make this promise.

Three rules keep the sharing complete:

- A blob is a `Box<QString>` (D15). A copy of the parent struct copies one
  pointer.
- `reconcile` keeps the old node when a parsed node is equal. A settlement or
  a JSON edit then adds no second copy of a state or of a sample list.
- An edit replaces a blob only when the content differs. The setter of a blob
  field compares the content first and keeps the old box when it is equal.

Step 2 measures the stress document against these values (see
[Measurement plan](#measurement-plan)).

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
| An object field, a union, a record, `z.json()` | Inline struct, `std::variant`, `QJsonValue` | No change |

An `std::optional` around a list stays, because an omitted key and an empty
array are different documents.

A sub-object stays inline in its parent. It is not boxed. Its lists are
`List<T>`, so a copy of the parent does not copy list content.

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
4. Emit `beforeCommand`. If a listener changed the root, run the edit again on
   the new root.
5. Push a `DocumentCommand` with the two roots. Its `redo()` installs the new
   root.
6. Run the D5 walk between the installed root and the previous root, and emit
   `changed(ChangeSet)`.

The install step is the same for an edit, an undo, a redo, a settlement and an
adopted external change.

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
Without it, a JSON edit gives a tree that shares nothing, and D4, D5 and D7 lose their value.

The adapter costs a full serialization and a full parse for each edit. It is a
migration tool. A counter reports each use, and step 3 ends when the counter
is zero for all registered edits.

## Sync, settlement and agent commands

### Settlement

`settleCommand(token, document)` receives the document that the server
resolved for a command. It changes to this sequence:

1. `fromJson` the server document.
2. `reconcile` it with the `after` root of the command.
3. If a listener changed the root in `beforeCommand`, rebase the settled root
   onto the current root (see Rebase).
4. Replace the `after` root of the command.
5. Install the root when the command is at the undo cursor.

`settleDocument` follows the same sequence with no command.

### Rebase

Two functions rebase JSON documents now: `rebaseHistoryDocument` in
[TimelineMerge.h](../src/server/sync/TimelineMerge.h) for an adopted external
change, and `nt::motion::rebaseDocumentDelta` for a settlement. `rebaseHistory`
calls the first for both roots of every command.

In step 3 the two functions become one typed function:

```cpp
schema::Root rebase(const schema::Root& snapshot,
                    const schema::Root& before, const schema::Root& after);
```

It uses the D5 walk between `before` and `after` to get the changed, removed
and inserted units. It then applies them to `snapshot` with the path-copy
helpers. A history root that the delta does not touch keeps its pointer, so a
rebase of a long history costs one walk for each root and copies only the
touched paths.

Until step 3, the JSON functions stay as the reference. The adapter is
`toJson`, rebase, `fromJson`, `reconcile`. The typed function ships after a
test proves that it gives the same result as the JSON function on the sync
test fixtures.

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

### Agent commands

An agent command calls `applyEdit(name, payload)` with a JSON payload. The
payload stays JSON (D9). Each edit decodes its payload once at entry, with a
generated payload struct where the schema has one. The agent path and the UI
path run the same edit function, so each headless tool keeps parity with its
UI gesture.

## QML models

The models receive `changed(ChangeSet)` as they do now. The content of
`ChangeSet` stays: clip ids with changed fields, track ids with changed
fields, marker ids, note ranges, document fields and the structural flags. The
source of the content changes from JSON comparison to the D5 walk.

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
  change still goes through the insert, remove and move path.
- The piano roll (`PianoRollController`, `MidiNotes`) reads `noteRanges` and
  updates only these rows. It reads `Note` values from the `flex_vector`
  directly. The `notes` JSON array and the separate
  `std::shared_ptr<const std::vector<MidiNote>>` copy are deleted.
- A QML read of a clip (`clipAt`, `effectClips`, the inspector) converts typed
  fields to `QVariant` on request. These reads are the crossings that the
  measurement counts.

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

- `bytesKeptPerUndoStep` changes its definition to the D7 cost: bytes that
  only the entry holds. The old definition counts serialized JSON. Record both
  for one step of the migration so the numbers can be compared.
- A counter for the nodes that one edit copies. The test asserts an upper
  limit that depends on the tree depth, not on the list length.
- A counter for uses of the JSON edit adapter.
- A timing of `toJson` on the worker for the stress document, with and without
  the address cache. Times do not gate CI.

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
- The D7 cost of a merged drag equals the cost of one edit from the first root
  to the last root.
- The history drops the oldest entry at the byte budget and keeps the minimum
  count (D18).
- After an edit of one clip field, `markers`, `transcript` and each list of
  each other clip have the same identity in the old root and the new root.
- After 100 note edits on a track with a 16 MB plugin state, each root holds
  the same `Box<QString>` address. The total cost of the history is below
  1 MB plus zero state bytes.
- An entry that changes one state counts its buffer one time. A setter call
  with equal content keeps the box address.
- A settlement with an equal state and equal analysis samples keeps both
  addresses (`reconcile`).
- The sum of the entry costs equals the allocator total for a known history
  (R6).
- `DocumentIndex` keeps its instance after a note edit and builds again after
  a clip move (D13). `registerMedia` changes a path with no new root.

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

- The typed `rebase` gives the same document as `rebaseHistoryDocument` and
  `rebaseDocumentDelta` on the `tst_sync` and `tst_syncmodel` fixtures.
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
- **R6: The byte cost of an entry is wrong.** A node that two entries share is
  counted in neither or in both. The budget then drops too early or too late.
  Mitigation: D7 states the rule, and each large value is one node with an
  address. A test compares the
  sum of the costs with the allocator total for a known history.
- **R7: `QUndoStack` cannot drop an entry by bytes.** Its limit is an entry
  count, and the limit can change only on an empty stack. Mitigation: see D10.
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
   7. **History.** Add the history class (D10) with the byte budget (D7, D18).
      `DocumentCommand` holds two roots (D4) and merges by `mergeId` (D6).
      Delete the note-only fast path, the compact snapshots,
      `m_rawStructureEpoch` and the three `const_cast` sites. Change the QML
      and C++ users of `undoStack` to the new class.
   8. **Hot edits.** Port these edits from JSON to typed edits: the note
      edits in `MidiNotes.cpp`, and the clip move, drag and trim edits. Each
      ported edit keeps its registry name and its payload. Each one gets a
      test that compares its result with the JSON edit on the stress document
      before the JSON edit is deleted.
   9. **Models.** `TrackListModel` and `LaneClipModel` read the `ChangeSet`
      and stop the comparison of `raw`. `PianoRollController` and `MidiNotes`
      read `List<MidiNote>` and `noteRanges`. Delete the
      `std::shared_ptr<const std::vector<MidiNote>>` copy.
   10. **Budgets.** Record the counters of
       [Measurement plan](#measurement-plan). Measure the leaf size for notes
       and the R9 limits. Lower the `note_patch`, `clip_drag` and `undo_redo`
       budgets in `ui-120hz.json`.
3. **Sync, agents and the remaining code. Delete `raw`.**
   1. **Savers.** `AutosaveController` and `CloudTimelineSaver` capture
      `m_root` on the UI thread and call `toJson` on the worker.
      `SnapshotJsonCache` changes its key to the node address and holds the
      root that it encoded last. `documentForSave`, `cloudDraft` and
      `withDraft` become functions from `schema::Root` to `QJsonObject`. The
      ThreadSanitizer tests of the test plan must pass.
   2. **Typed rebase.** Add `rebase(snapshot, before, after)` in
      `src/server/sync/`. Add a test that runs it and the two JSON functions
      on the `tst_sync` and `tst_syncmodel` fixtures and compares the
      documents. Then change `rebaseHistory`, `settleCommand` and
      `settleDocument` to the typed function, and delete
      `rebaseHistoryDocument` and the call to `rebaseDocumentDelta`.
      `mergeTimelineDocuments` stays on JSON (see [Merge](#merge)).
   3. **Remaining edits.** List the registered edits by the adapter counter
      from one run of the stress workload and the agent scenarios. Port them
      in this order, one edit family for each commit, with the comparison
      test of step 2.8. An agent command and its UI gesture share the edit, so
      one port serves both.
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

## Open questions

No question is open. Q1 to Q9 are decisions:

| Question | Decision |
|---|---|
| Q1: history class | D10 |
| Q2: runtime data | D13 |
| Q3: player types | D11 |
| Q4: clip list layout | D14 |
| Q5: persistent lists | D15 |
| Q6: skipped `.refine` rules | D16 |
| Q7: note id type | D17 |
| Q8: undo budget | D18 |
| Q9: immer dependency | D12 |

D18 records the user decision on the undo budget. Its budget and floor values
are defaults that the step 2 measurement checks.
