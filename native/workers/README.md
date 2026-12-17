# NodeTool.Workers (`native/workers`)

`NodeTool.Workers` is the GPU workers panel: the workers the server rents on RunPod, Vast.ai and Verda. It lists profiles and instances with status, uptime and cost, starts a worker from a profile or a ComfyUI preset, and keeps Stop, Terminate and Stop all one click away, because pods bill continuously. It ports the web `useWorkers` hook and `WorkersPanel` component. [`native/node-editor`](../node-editor/README.md) hosts it in its Workers dock.

The package owns no network access. The host injects the server calls, so the package links only [`nodetool_ui_primitives`](../ui_primitives/README.md) and Qt Core, Qml, Quick and QuickControls2.

## Targets

[CMakeLists.txt](CMakeLists.txt) is a subproject for `add_subdirectory`. It declares no `project()` and adds `../ui_primitives` when `nodetool_ui_primitives` is not defined.

| Target | Kind | Contents |
|---|---|---|
| `nodetool_workers` | `STATIC` library and QML module `NodeTool.Workers` | [src/WorkerFleet.h](src/WorkerFleet.h), [qml/WorkersPanel.qml](qml/WorkersPanel.qml), [qml/WorkerProfilesDialog.qml](qml/WorkerProfilesDialog.qml), [qml/WorkerApiKeyCard.qml](qml/WorkerApiKeyCard.qml) |
| `nodetool_workersplugin` | Static QML plugin | Import it with `Q_IMPORT_QML_PLUGIN(NodeTool_WorkersPlugin)` |
| `workers-tests` | Test executable (`BUILD_TESTING`) | [tests/tst_workers.cpp](tests/tst_workers.cpp) with the fake server [tests/FakeWorkerServer.h](tests/FakeWorkerServer.h) |

## Interface

`nodetool::workers::WorkerFleet` is a `QObject`, registered as an uncreatable QML type. It is used on the UI thread only. `WorkersPanel.qml` takes it as `required property WorkerFleet fleet` and emits `closeRequested()`.

The host injects two functions. Each calls its reply once, on the UI thread.

| Function | Setter | Purpose |
|---|---|---|
| `Transport` | `setTransport` | Runs a tRPC `worker.*` query or mutation. A new transport clears the state and drops the replies of the previous one. A null transport shows the "No server connected" state |
| `ApiKeyStore` | `setApiKeyStore` | Stores a provider key by secret name (`RUNPOD_API_KEY`, `VAST_API_KEY`). With verify, it checks the key first and reports `rejected` without keeping it. Null fails every save |

`WorkerFleet::trpcApiKeyStore(transport)` builds an `ApiKeyStore` over the transport (`settings.secrets.validate`, then `settings.secrets.upsert`) for hosts with no secrets service.

The node editor binds both in `bindWorkerFleet` ([src/host/WorkerFleetBinding.h](../node-editor/src/host/WorkerFleetBinding.h)): the transport goes through `EditorRpc`, and keys are stored through `EditorHost::secrets()`.

## Tests

```bash
ctest --test-dir <build> -R '^workers-tests$' --output-on-failure
```

The tests drive `WorkerFleet` and `WorkersPanel.qml` against the fake server, offscreen.
