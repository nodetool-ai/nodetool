# Timeline document service

By default, the service opens one timeline JSON file into an in-memory draft. Build the
`timeline-document-service` target with `NT_TIMELINE_DOCUMENT_SERVICE=ON`.
Run it with the JSON file as its sole argument. It prints a JSON line with the
ephemeral loopback port, connection token, service name, protocol version,
document kind, and persistence capability. Requests and replies are
newline-delimited UTF-8 JSON objects.

## Shared sessions and protocol 2

Use `--shared --state CHECKPOINT SEED` with the same canonical seed, kind,
checkpoint and home directory for all local callers. The first process holds
the discovery lock, writes a private endpoint and listens on loopback.
Further invocations print that endpoint and exit. Authenticate and keep the
socket open. The owner exits three seconds after the final disconnect or
after ten seconds without a first connection. The standalone mode remains
available for isolated tests. Never mix launch modes for one live document.

Version 2 transmits typed media track changes as `mediaTracks` row deltas.
Clients must apply them alongside clips, markers and tracks. Use the complete
metadata value for untyped extension data. Reject version 1 endpoints before
attaching. Upgrade all readers together.

## Script mode

Run `timeline-document-service --script script.json`. Accepts a script resource
containing `document.sections` or the inner document itself. A section needs
a lines array. Sections, lines and cast members each need stable nonempty
IDs unique within their respective collection across the script. Snapshots
preserve the input envelope. Use `commands` for the 14 editing operations,
including optional fields and required fields. For example, after opening
a fresh script with a line named line-001, send

```json
{"op":"edit","name":"patchScriptLineText","payload":{"lineId":"line-001","text":"Hello"},"expectedRevision":0,"mutationId":"demo-line-001"}
```

The service uses the same script authoring functions as the native editor.
Clients apply changes to sections, lines and cast by ID. Apply removals,
then field assignments and unsets. Rebuild section and cast order only if
an order is supplied. Apply lineOrder entries to their corresponding sections
after updating the global set of lines. Preserve untouched fields and missing
optional collections. See tests/document_script.py for a complete client.
Connect to this mode explicitly with a protocol client.

## Storyboard mode

Run `timeline-document-service --storyboard board.json` to open a single board
as a session. Supply either a JSON object with a shots array or a resource whose
document contains that array. Each shot needs a unique, nonblank string ID.
The snapshot preserves the input shape. The service leaves the file untouched.
This mode targets protocol clients. The native storyboard UI still edits locally.

Open the connection with the advertised token. A storyboard snapshot includes
`"kind":"storyboard"`. Use its current revision in each request. For example,
to move shot a to the second position in scene two on a fresh board, send

```json
{"op":"edit","name":"moveShot","format":"canonical","payload":{"shotId":"a","sceneId":"two","position":1},"expectedRevision":0,"mutationId":"move-001"}
```

The position is a zero-based signed 32-bit integer within the destination scene
after removing the shot. The existing storyboard operation clamps it to the
available range. An empty scene ID removes the assignment. A scene with no
other shots uses the shot's previous position. Scene IDs are free-form here.
No other operation is advertised for storyboard edits. Revision checks, replay,
atomic groups and shared undo and redo follow the timeline session rules.

Storyboards emit `changed` with `kind` set to `storyboard`. Index the previous
shots by stable ID before applying any changes. For each entry in `shots.order`,
place the original shot with the given `id` at array offset `at`. All placements
are simultaneous. Apply each `shots.fields` entry by ID, assigning fields from
`set` and removing those listed in `unset`. Only `index` and `scene_id` can change.
Keep unrelated data and drafts locally. On a revision gap request a fresh snapshot.

## Timeline protocol

| Operation | Request fields | Response |
| --- | --- | --- |
| `open` | `token` | `snapshot` with `revision` and `document`. Opens the connection and subscribes it to future edits. |
| `read` | | Current `snapshot` for resynchronization. |
| `commands` | optional `format` | Command names, payload contracts, and current `revision`. |
| `edit` | `name`, object `payload`, `expectedRevision`, `mutationId`, optional `format` | `changed` broadcast on success. |
| `edit_batch` | `edits`, optional `label`, `expectedRevision`, `mutationId`, optional `format` | One atomic `changed` broadcast on success. |
| `split_clip` | `clipId`, `atMs`, `expectedRevision`, `mutationId` | Backward-compatible request for `splitClipAtTime`. |
| `undo`, `redo` | `expectedRevision`, `mutationId` | `changed` broadcast on success. |

Send `open` first on each connection. Revision zero is the normalized input.

## Discovering and submitting commands

Use `{"op":"commands","format":"canonical"}` to get the canonical names in
`commands`. A request without `format` returns the legacy names in that array. Both responses include `canonicalCommands`,
`legacyCommands`, `contracts` keyed by canonical name, and a `legacyAliases`
map from legacy name to its related canonical operation. Each contract lists
its accepted `fields`, the `payload` requirements, and `legacyNames`.

Use `"format":"canonical"` on `edit` or `edit_batch` for validated canonical
requests. New names such as `moveClips` always use their canonical contract.
Omitting the format, or selecting `legacy`, preserves the old payload
semantics for names shared with the legacy list. It also permits a batch
with both canonical-only and legacy names. A malformed canonical payload
returns `invalid_payload`. Legacy names used with the canonical format return
`unknown_command`. The desktop client selects canonical requests where the
conversion preserves the original behavior.

```json
{"op":"edit","format":"canonical","name":"moveClips","payload":{"clipId":"c","frames":1},"expectedRevision":0,"mutationId":"editor-1"}
```

- `moveClips` takes `clipId` for a single clip or nonempty `selectedIds` for
  selection movement. A supplied `clipId` is the anchor and must belong to a
  supplied selection. With only IDs, the first is the anchor. Supply exactly
  one of finite `deltaMs` or integer `frames`. Frames use the native frame
  grid and keep the track assignment. A millisecond move can specify
  `toTrackId` for the anchor.
- `trimClip` and `rippleTrimClip` both require `clipId`, `edge` (`start` or
  `end`) and `deltaMs`. `deleteClips` and `rippleDeleteClips` take a clip ID
  or a selection. The ripple operations have separate commands and can
  take `untargetedTrackIds` and `syncLockOffTrackIds`, each empty by default.
- `splitClips` uses `atMs` and an explicit `scope`. Supply `clipId` for
  `clip`, nonempty `selectedIds` for `selection`, or no IDs for `all`.
  Only `all` searches every unlocked track. Legacy playhead cuts retain
  their original empty-selection behavior.
- `createTrack` takes a track `type`, optional `name`, and optional
  `atIndex`. Omitting `atIndex` appends. `setTrack` takes `trackId`,
  `property` and `value`. It accepts a string for `name`, a number for
  `heightPx`, and booleans for `visible`, `locked`, `muted` and `solo`.
- `markers.add`, `markers.update` and `markers.remove` keep their separate
  actions. Removal takes a bulk `ids` list or a single `id`. Legacy
  `addMarker` still preserves additional marker fields, while canonical
  `markers.add` accepts the fields in its contract. Transition and frame
  hold commands likewise retain separate operations for their different
  edits.

The service dispatches allowlisted commands through the native typed edit
registry and document validator. IDs in the source clip, track and marker
collections must be unique and nonempty within each collection.

## Opening the native editor

Run the service with a timeline JSON file and keep it running. Use the
`port` and `token` from its first output line in a separate terminal:

```sh
NODETOOL_TIMELINE_DOCUMENT_SERVICE_TOKEN=TOKEN nodetool-timeline --document-service-port PORT
```

Open each editor window with the same endpoint to share its draft and
history. The Document Bar and keyboard Undo and Redo use that shared
history, including changes made by another editor or a JSON client. An
editor sends one mutation at a time and installs confirmed service state.
A conflicting edit is refused and the editor refreshes from the service.
The Document Bar shows connection and edit status and lets you reconnect
after a disconnect. Reconnecting loads a fresh snapshot from the same
session. The editor keeps the last confirmed state visible while offline.

The native client reads a full JSON snapshot on open or resynchronization.
It applies subsequent deltas directly to the model's immutable typed root.
Inserted or replaced rows and changed metadata fields are decoded
individually, and unchanged rows and subtrees are shared. A malformed delta
triggers a snapshot refresh without applying any part of that delta. The
client discards the wire data after processing it. In service mode, explicit
editor JSON reads serialize on demand and bypass the model's JSON caches.

This mode opens into an empty window. Local document switching, save and
autosave are disabled. The service supports only its advertised document
commands. Editor features that require a local document write, such as
timeline renaming, clipboard import, and media generation, are unavailable
in this mode. Its JSON session supplies no filesystem base path or asset
transport, so a service-opened document may lack playable media. Launch
without the service option for ordinary file or server editing.

## Recording track automation

`setTrackAutomationMode` takes `trackId` and a mode of `off`, `read`,
`touch`, `latch`, or `write`. `writeTrackAutomationPass` takes `trackId`,
a mixer parameter or device target, and a `pass` containing `startMs`,
`endMs`, and an array of strictly time-ordered `{timeMs, value}` samples.
The first and last samples must match the pass boundaries. An optional
`base` supplies the return value when there is no prior curve. When
`wasWrite` is true, the pass changes an armed Write track to Latch.

The native recorder submits completed passes in order. A lost connection
leaves unconfirmed passes in memory while the editor stays open. Reconnecting
resends the original request to recover its receipt. A refused pass stays
queued and the document bar offers a retry after the underlying condition
has been corrected. Each accepted pass is an undo step shared by subscribers.

## Grouping edits into one undo step

Send one `edit_batch` request with 1 to 32 ordered `{name, payload}` objects
and an optional string `label` of up to 128 UTF-16 code units. The same
1 MiB request limit applies. Each member is a registered native command,
with an object payload. Only the completed group is visible to subscribers.

```json
{"op":"edit_batch","format":"canonical","edits":[{"name":"markers.add","payload":{"id":"marker-1","timeMs":2000}},{"name":"markers.update","payload":{"ids":["marker-1"],"patch":{"label":"Cut"}}}],"label":"Mark the cut","expectedRevision":0,"mutationId":"editor-2"}
```

Members run in order against a private draft, so a later member can refer to
an earlier change. A refused, invalid or unknown member rejects the entire
group. The error includes a zero-based `failedIndex` for member failures.
A group whose final state equals the starting document returns
`batch_no_change`. Rejections preserve the revision and both history stacks.

A successful group advances the revision once and sends one net delta.
Undo and redo each restore the entire group in one step, including IDs
generated by its members. Its `label`, when supplied, appears on the commit,
undo, and redo events. Retry the original group with the same mutation ID for
a replay receipt.

## Applying a change

Each `changed` event carries `baseRevision`, `revision`, `mutationId` and
`op`. Apply it once at the matching base revision. Request a fresh snapshot
if the revisions diverge. Every snapshot and change includes the current
`history` object with `canUndo`, `canRedo`, `undoText` and `redoText`.
These values include changes by every client.

1. For clips, remove the IDs in `removed`. If `clipOrder` is present, reorder
   the retained rows by that ID list. Insert each `{index, clip}` entry in
   `inserted` by ascending final index. A modified clip is removed and
   reinserted under its existing ID.
2. Apply optional `tracks` and `markers` patches in the same way. Their keys
   are `removed`, `inserted`, optional `order`, and optional `present`. Insert
   entries contain `{index, track}` or `{index, marker}`.
3. Optional `present` indicates whether the corresponding collection key
   exists after the edit. For clips the equivalent field is `clipsPresent`.
4. Optional `metadata` contains an `unset` list of top-level keys to delete
   and a `set` object of top-level values to merge. This includes changes
   such as tempo creation.

Every accepted edit advances the revision once. Errors are private to the
sender and include `code`, current `revision`, and `mutationId`. A stale
write returns `revision_conflict` by default. With `allowIndependent: true`,
a canonical marker add, update or removal may cross only canonical move,
trim or split operations and the direct split_clip command. The reverse
direction is also allowed. The retained 128 receipts establish which edits
intervened. The command runs against the current root and must preserve the
other domain. The event names the actual `baseRevision` and `rebasedFrom`.
All other stale edits, batches, undo and redo require a fresh read.
Use `requiresMutationId` to require a retained successful predecessor.
An intervening undo invalidates the dependency. A failed batch publishes
nothing. Global undo always affects the most recent accepted group across
all authors. Retrying one of the last 128 accepted
requests with the same mutation ID and identical fields returns `replay`
with its original revision. Reusing the ID with different fields returns
`mutation_id_reused`. A replay is a receipt only. Use `read` to catch up.

The service shares one undo/redo history across subscribers and retains 64
undo entries. Editing after an undo clears redo history. Input is limited to
16 MiB. Requests are limited to 4 KiB before authentication and 1 MiB
afterward, including the newline. The server accepts up to 16 connections. Slow readers can reconnect for a snapshot. The source file remains unchanged.
With --state, the checkpoint retains the session across process restarts.
Project persistence requires a separate acknowledged project write.
Structural timeline edits prune orphaned typed tracking records.

## Tests

Configure the native build with `NT_TIMELINE_DOCUMENT_SERVICE=ON` and
`BUILD_TESTING=ON`. Build the `timeline-document-service` target. Run
`ctest --output-on-failure -R '^tst_timeline_document_'` from the build directory.

- `service` covers the protocol, document fixtures, multiple subscribers and split behavior.
- `registry` checks legacy editing, atomic groups, receipts and undo history.
- `contracts` exercises the canonical operations and checks malformed requests.
- `semantics` checks that splits partition source and timeline intervals, including linked
  A/V. Fixed random seeds drive a separate history model through three live clients.
  The reference model tracks position, revision, undo and redo across accepted,
  rejected and retried requests. A late client reopens the session every 32 steps.

The semantic checks cover unit-speed media, plus a bounded model of one moving clip
and one locked clip. Their scope excludes arbitrary rate curves and general concurrent
merge policies. The service runs as a separate process and needs no GUI or device.

Run `python3 native/timeline/tests/bench_document_service.py ./timeline-document-service 200`
to measure warm two-client round trips for registered splits.

## Recoverable sessions

Run `timeline-document-service --state session.json timeline.json` to persist
edits in a separate checkpoint. Script and storyboard modes also accept
`--state`. Use the same seed file and checkpoint path when restarting.
The checkpoint has one process owner. A changed seed or a second owner causes
startup to fail. The seed remains read-only. This mode uses a local session
checkpoint independent of the daemon database. Checkpoints may occupy up to
128 MiB. A failed checkpoint write returns `checkpoint_write_failed` and leaves
the previously accepted draft and saved revision in place.

With `--state`, every accepted edit, undo and redo is recoverable after process
termination. Snapshots and edit events also report `savedRevision`. To advance
it, send `save` with `expectedRevision`, `expectedSavedRevision`, and a
`mutationId`. Both revisions must match. A successful save broadcasts
`saved` to all open clients without adding an edit to the history. Retrying
the most recent save with the same request returns `save_replay` to the sender.
`read_saved` returns the last explicitly saved document in a `saved_snapshot`
message. When the draft revision is ahead of the saved revision on restart,
`read` returns the recovered draft, including undo and redo. Clients must retain
buffered inputs until the service acknowledges them.
