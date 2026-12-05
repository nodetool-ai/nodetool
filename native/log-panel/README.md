# Log panel

`nodetool_log_panel` is the shared log list for native editors. It provides the
QML module `NodeTool.LogPanel` with two types.

- `LogModel` (C++) groups consecutive identical entries, counts repeats, filters
  by level and search text, and pins validation diagnostics above stored entries.
  It keeps at most `kMaxStoredGroups` stored groups. It runs on the UI thread only.
- `LogPanel` (QML) shows a `LogModel` with filter buttons, a search field and an
  empty state. It emits `entryActivated(targetId)` when the user clicks the target
  button of a row.

An entry names its target with an opaque `targetId`, a display `targetLabel` and
a raw `targetName`. The host encodes and decodes `targetId`. The panel shows the
target button only when `targetLabel` is not empty. Search matches all three. A
consecutive repeat that brings the first `targetName` upgrades the label.
`firstSequence` and `lastSequence` hold a host-defined ordinal, such as a game
tick. Set `sequenceFormat` and `sequenceRangeFormat` to translated text, such as
`qsTr("T%1")`. Set `pinnedSource` to the source of pinned diagnostics.

The game editor uses it in `native/game/qml/ConsolePanel.qml`, with the target
codec in `native/game/src/editor/ConsoleTarget.h`.

## Tests

- `tst_log_model`: grouping, label upgrade, filters, pinned diagnostics, sources, eviction.
- `tst_log_panel_qml`: QuickTest suite in `tests/qml`, offscreen. `LogModel`
  is creatable from QML, so the tests use it directly as the fake.
