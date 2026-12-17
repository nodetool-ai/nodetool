# NodeTool.RunTrace (`native/run-trace`)

`NodeTool.RunTrace` is the stored run trace panel. It lists the runs of a workflow, draws the server and browser span lanes, shows the details of one span, and pages through the run's logs with level and source filters. It ports the web `TracePanel` component over the server's `runs.*` tRPC queries. [`native/node-editor`](../node-editor/README.md) hosts it in its Run trace dock.

The package owns no network access. The host injects the query function, so the package links only [`nodetool_ui_primitives`](../ui_primitives/README.md) and Qt Core, Gui, Qml, Quick and QuickControls2.

## Targets

[CMakeLists.txt](CMakeLists.txt) is a subproject for `add_subdirectory`. It declares no `project()` and adds `../ui_primitives` when `nodetool_ui_primitives` is not defined.

| Target | Kind | Contents |
|---|---|---|
| `nodetool_run_trace` | `STATIC` library and QML module `NodeTool.RunTrace` | [src/RunTraceController.h](src/RunTraceController.h), [qml/RunTracePanel.qml](qml/RunTracePanel.qml) and its parts: `TraceSpanLane`, `TraceSpanPicker`, `TraceSpanDetails`, `TraceLogList`, `TraceLogDetails`, `TraceAttributeList` |
| `nodetool_run_traceplugin` | Static QML plugin | Import it with `Q_IMPORT_QML_PLUGIN(NodeTool_RunTracePlugin)` |
| `run-trace-tests` | Test executable (`BUILD_TESTING`) | [tests/tst_run_trace.cpp](tests/tst_run_trace.cpp) with the fake server [tests/FakeRunServer.h](tests/FakeRunServer.h) |

## Interface

`nodetool::runtrace::RunTraceController` is a `QObject`, registered as an uncreatable QML type. `RunTracePanel.qml` loads as `qrc:/qt/qml/NodeTool/RunTrace/RunTracePanel.qml`, takes it as `required property RunTraceController controller`, and emits `closeRequested()`, `askAgentRequested(runId, spanId)` and `reportRequested(source, text)`.

| Call | Purpose |
|---|---|
| `setQuery(Query)` | The host's tRPC query function for `runs.list`, `runs.get`, `runs.trace` and `runs.logs`. It calls its `Reply` once, on the UI thread, with the reply data or an error. A new query clears every run, span and log, and drops the replies of the previous one. A null query shows "Connect to a server first" |
| `setWorkflow(id, name)` | The workflow whose runs the panel lists. An empty id lists every run |
| `setActive(bool)` | Polls a running run while the panel is shown |

The node editor binds the query in `bindRunTrace` ([src/host/PanelBindings.h](../node-editor/src/host/PanelBindings.h)): each call goes through `EditorRpc::query`.

## Ownership and threading

The host owns the controller and passes a non-owning pointer to the panel. The controller owns its poll and copy timers by value. It is used on the UI thread only. A reply holds a `QPointer` to the controller and the request's scope and sequence, so a reply after `setQuery`, a newer request of the same kind, or the controller's destruction is dropped.

## Tests

```bash
ctest --test-dir <build> -R '^run-trace-tests$' --output-on-failure
```

The tests drive `RunTraceController` and `RunTracePanel.qml` against the fake server, offscreen. The editor keeps `node_editor_run_trace_tests` as the wire contract test: it opens the panel from the status bar of an `EditorWindow` against a local HTTP server, through `EditorRpc`.
