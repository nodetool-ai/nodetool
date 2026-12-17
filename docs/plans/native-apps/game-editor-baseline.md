# Game editor baseline (A0)

Step A0 of the [game editor migration](game-editor-migration.md) recorded this
baseline before any I/O moved. Machine: macOS 27, Apple Silicon, Homebrew Qt
6.12.0, `RelWithDebInfo`, `QT_QPA_PLATFORM=offscreen`.

## Guard

`native-game-editor-io` runs `native/game/tests/check_editor_io.py`. It
inspects 30 files under `src/editor`. The allowlist is
`AssetBrowserModel.cpp` (`QDir`), `EditorController.cpp` (`QDir`, `QFile`,
`QSaveFile`, `std::async`) and `Main.cpp` (`QDir`). A `QSaveFile` added to
`SceneListModel.cpp` made the check fail with `names QSaveFile`. The probe was
then reverted.

## Editor tests

| Test | Result |
|---|---|
| `native-game-editor-io` | Pass |
| `native-game-chat-host` | Pass |
| `native-game-editor-gestures` | Pass |
| `native-game-editor` | Aborts in `externalSaveConflictAndMissingAsset` |
| `native-game-editor-ui` | Fails on macOS |

- `externalSaveConflictAndMissingAsset` throws an uncaught
  `std::filesystem::filesystem_error` from `canonical` on the missing
  `missing.gltf`. The same throw ends `game-editor` when a document names an
  asset that is not on disk. The other 27 functions pass.
- `editor_ui_test.py` sets `QT_QPA_PLATFORM=xcb`, so the editor does not start
  on macOS and the socket never appears.
- `externalPlayerResolutionAndTempDocument` needs `game-player` next to the
  test binary. It fails when only the test targets are built.

## Timings

The only fixture document that passes schema validation is
`tests/fixtures/anisotropic3d/game.json` (1,231 bytes, one 19,924-byte
`grazing.glb`). The Kindle, Lumen and Neon Drift documents in the games
workspace fail with `Value does not match schema alternatives`.

| Measurement | Result |
|---|---|
| Process start and open to first socket reply | 0.46 to 0.48 s |
| Save through the socket `save` operation | 1 to 3 ms |
| Process start and open to first frame (`--screenshot`) | 0.50 to 0.67 s |

The open time includes process start, because the editor opens the document
before its event loop runs. Repeat these numbers with a larger valid document
when one exists.

## Sanitizers

CI runs both jobs in the `editor-sanitizers` matrix of
`.github/workflows/native-game.yml`. Local runs used macOS, where ASan leak
detection is not available.

- ASan and UBSan (`GAME_SANITIZERS=ON`): no reports. `game-chat-host-tests`
  passes. `game-editor-tests` passes the same functions as the plain build.
- TSan: one race in editor code.
  `ThumbnailImageResponse` in `GameAssetThumbnailProvider.cpp` reads its
  `std::shared_ptr<SharedState>` on the main thread while the thread pool
  task writes it. Four more reports sit in `QString`, `QArrayDataPointer`
  and `QWeakPointer::isNull` frames in both test binaries. Qt is not built
  with TSan, so these can be false positives. Confirm them on the Linux CI
  job.
