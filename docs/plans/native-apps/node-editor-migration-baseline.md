# Node editor migration baseline (A0)

This file records the state of `native/node-editor` before step A1 of
[the migration plan](node-editor-migration.md). Later findings compare
against it.

## Setup

- Machine: macOS (Apple Silicon), Homebrew Qt 6, AppleClang.
- Build: `cmake -S native/node-editor -B native/node-editor/build-release -G Ninja -DCMAKE_BUILD_TYPE=Release`,
  then `cmake --build native/node-editor/build-release -j6` (about 5 minutes).
- The build needs `scripts/setup-agent-env.sh` and `npm run build:packages`
  first. The guest module builds import `esbuild` and the packages' `dist/`.
- Tests: `QT_QPA_PLATFORM=offscreen QT_QUICK_BACKEND=software ctest --test-dir native/node-editor/build-release -LE render -j1 --timeout 600`.
- Base commit: `107fa470d1` plus the A0 commits (I/O guard, account
  configure order).

## Result

126 of 154 non-render tests pass. Total time is 1967 seconds.

The guard `node_editor_io_guard` passes. It inspects 274 files under `src/`
and allowlists 48 files. The plan estimated 34. The 48 includes headers and
sources that name a network token.

### Large-graph fixture

`node_editor_large_graph` passes in 24.65 seconds. The test does not print an
open time for a document. These are its per-operation figures at N=2000:

| Case | add (us) | connect (us) | move (us) | event loop (us) |
|---|---|---|---|---|
| document | 5.5 | 905 | 5.0 | 4.7 |
| window | 134.8 | 11580 | 140.2 | 64010 |

`drag()` with 72 nodes: 1291 us for each move, 3660 us maximum.

### Connect to first workflow list

Not measured. The measurement needs a running server, and no harness in the
editor records this interval. A1 adds the measurement with `EditorHost`.

### Failing tests

Many failures are offscreen-platform differences on macOS (clipboard, focus,
pointer state). `node_editor_local_run` fails because the guest bundle is not
built (`node native/graph-runner/guest/build.mjs`). CI builds it. Treat these
as the starting state, not as regressions of A1.

With the bundle built at `native/graph-runner/build/guest.js`,
`node_editor_local_run` passes in `build-release` (103.74 s, rerun during A5).
`runs_local_runner` in `native/runs` also passes on the same bundle under
ASan and UBSan.

`node_editor_media_gallery_host` failed because its fixture node type
`Fixture.Gallery` has a generic card. Since the web-parity card visibility,
only Output, Preview and content cards show run output on the canvas. The
fixture now uses `nodetool.output.Output`, and 11 of 13 cases pass. The two
cases that still fail press Return on a context menu entry
(`rasterImageOpensFromKeyboardMenu`, `imageQuickActionsCreateConnectedNodes`).
The menu does not activate the entry under the offscreen platform, as in
`node_editor_menus`.

| Test | Result | Seconds |
|---|---|---|
| `node_editor_data_table` | Failed | 0.74 |
| `node_editor_workflow_browser_component` | Failed | 1.96 |
| `node_editor_dynamic_card` | Failed | 23.79 |
| `node_editor_exit_drainsJobThatOutlivesSession` | Failed | 0.70 |
| `node_editor_workflow_tabs` | Failed | 24.58 |
| `node_editor_workflow_tabs_drag` | Failed | 40.13 |
| `node_editor_viewport_navigator` | Failed | 10.58 |
| `node_editor_inline_title` | Failed | 20.14 |
| `node_editor_navigation` | Failed | 2.62 |
| `node_editor_group_authoring` | Failed | 25.26 |
| `node_editor_node_actions` | Failed | 30.64 |
| `node_editor_ui` | Failed | 45.42 |
| `node_editor_authoring_ui` | Failed | 3.83 |
| `node_editor_generation_history_ui` | Failed | 1.65 |
| `node_editor_canvas_media_host` | Failed | 188.67 |
| `node_editor_media_gallery_host` | Failed | 141.19 |
| `node_editor_menus` | Failed | 108.65 |
| `node_editor_queue_ui` | Failed | 4.35 |
| `node_editor_subgraph` | Failed | 28.61 |
| `node_editor_queue_data` | Failed | 21.64 |
| `node_editor_instant_update_local` | Failed | 0.73 |
| `node_editor_subgraph_card` | Failed | 18.37 |
| `node_editor_property_behavior` | SegFault | 308.09 |
| `node_editor_selection_presentation` | Failed | 53.40 |
| `node_editor_quick_canvas` | Failed | 86.12 |
| `node_editor_quick_canvas_dpr1.5` | Failed | 89.41 |
| `node_editor_local_run` | Failed | 0.69 |
| `node_editor_property_picker_host` | Failed | 64.64 |

### Passing tests

| Test | Seconds |
|---|---|
| `node_editor_generations_panel` | 1.27 |
| `node_editor_examples_panel` | 1.22 |
| `node_editor_workers_panel` | 0.63 |
| `node_editor_schema` | 0.38 |
| `node_editor_account_control_component` | 1.81 |
| `node_editor_canvas_interaction` | 0.97 |
| `node_editor_run_trace` | 5.90 |
| `node_editor_large_graph` | 24.65 |
| `node_editor_chat_tools` | 7.59 |
| `node_editor_remaining_property` | 2.54 |
| `node_editor_exit_timesOutOnJobIgnoringStop` | 0.48 |
| `node_editor_exit_editorExitsWithinGraceAndKeepsTabs` | 3.74 |
| `node_editor_lineage_host` | 2.68 |
| `node_editor_canvas_drop` | 12.80 |
| `node_editor_inline_host` | 1.67 |
| `node_editor_inline_property` | 1.42 |
| `node_editor_server_sync_host` | 2.31 |
| `node_editor_library_panel` | 2.86 |
| `node_editor_autosave_host` | 2.82 |
| `node_editor_group_presentation` | 0.82 |
| `node_editor_incremental_projection` | 0.85 |
| `node_editor_card_warning` | 0.96 |
| `node_editor_node_focus` | 0.19 |
| `node_editor_smoke` | 1.90 |
| `node_editor_media_ui` | 5.06 |
| `node_editor_runtime_ui` | 1.93 |
| `node_editor_run_reconnect` | 10.83 |
| `node_editor_structured_ui` | 0.73 |
| `node_editor_dynamic_ui` | 1.13 |
| `node_editor_dynamic_ports` | 0.72 |
| `node_editor_canvas_authoring` | 5.66 |
| `node_editor_catalog` | 7.33 |
| `node_editor_node_menu_component` | 0.53 |
| `node_editor_tab_bar_component` | 0.58 |
| `node_editor_header_row_component` | 0.59 |
| `node_editor_node_info_component` | 0.51 |
| `node_editor_toolbar_component` | 0.56 |
| `node_editor_viewport_component` | 0.60 |
| `node_editor_setup_guide_component` | 0.60 |
| `node_editor_run_output_component` | 0.55 |
| `node_editor_chat_window_component` | 0.37 |
| `node_editor_inspector_component` | 0.57 |
| `node_editor_canvas_media` | 3.15 |
| `node_editor_composition` | 3.85 |
| `node_editor_compatible_picker` | 1.22 |
| `node_editor_compatible_picker_host` | 3.20 |
| `node_editor_reroute_presentation` | 0.92 |
| `node_editor_creation` | 0.74 |
| `node_editor_body_connection` | 0.97 |
| `node_editor_body_drop_host` | 6.38 |
| `node_editor_price_chip` | 1.36 |
| `node_editor_output_renderers` | 1.24 |
| `node_editor_rich_output_host` | 7.21 |
| `node_editor_pcm` | 1.34 |
| `node_editor_live_audio_visualizer` | 2.30 |
| `node_editor_image_comparison` | 3.93 |
| `node_editor_versions` | 2.09 |
| `node_editor_code_property` | 3.32 |
| `node_editor_code_editor_dialog` | 2.77 |
| `node_editor_versions_host` | 1.80 |
| `node_editor_version_history_polish` | 8.87 |
| `node_editor_setup_host` | 6.04 |
| `node_editor_pack_setup_host` | 9.21 |
| `node_editor_comfy_backend_host` | 2.82 |
| `node_editor_chat` | 13.58 |
| `node_editor_document_property` | 2.86 |
| `node_editor_runtime_install` | 8.49 |
| `node_editor_window_parity` | 19.92 |
| `node_editor_card_bodies` | 44.76 |
| `node_editor_media_cards` | 7.91 |
| `node_editor_header_row` | 18.53 |
| `node_editor_chrome_parity` | 20.15 |
| `node_editor_canvas_chrome` | 5.51 |
| `node_editor_quick_canvas_dpr1.25` | 92.88 |
| `node_editor_quick_canvas_dpr2` | 89.41 |
| `node_editor_io_guard` | 0.18 |
| `model-picker-tests` | 0.47 |
| `model-picker-visual-tests` | 0.70 |
| `media-tests` | 0.45 |
| `files-tests` | 1.38 |
| `tst_storydrafts` | 0.48 |
| `tst_storyboardmarkdown` | 0.19 |
| `storyboard_markdown_oracle` | 0.47 |
| `tst_scriptauthoring` | 0.16 |
| `media-player-tests` | 0.52 |
| `chat-model-tests` | 2.94 |
| `chat-quick-tests` | 40.34 |
| `chat-transport-tests` | 6.00 |
| `chat-client-tests` | 2.60 |
| `chat-ui-bench` | 2.03 |
| `chat-appearance-tests` | 0.17 |
| `chat-appearance-ui-tests` | 0.56 |
| `tst_chat_local_backend` | 1.75 |
| `nodetool-chat-test-self-test` | 1.17 |
| `tst_chat_host_backend` | 6.60 |
| `tst_chat_claude_agent_backend` | 0.92 |
| `node_editor_lineage` | 1.17 |
| `node_editor_media_tests` | 1.46 |
| `node_editor_media_gallery_model` | 0.19 |
| `node_editor_runtime_tests` | 0.23 |
| `node_editor_run_tests` | 0.58 |
| `node_editor_preview_source_assets_tests` | 0.17 |
| `node_editor_bug_report_tests` | 0.16 |
| `node_editor_properties` | 0.22 |
| `node_editor_number_input` | 0.18 |
| `node_editor_document` | 0.82 |
| `node_editor_workflow_merge` | 0.19 |
| `node_editor_server_tests` | 3.65 |
| `node_editor_autosave_tests` | 3.76 |
| `node_editor_server_sync_panel` | 1.73 |
| `node_editor_reroute_live` | 0.44 |
| `node_editor_bundled_server_tests` | 0.21 |
| `node_editor_browser` | 1.67 |
| `node_editor_layout` | 0.50 |
| `node_editor_selection_layout` | 0.33 |
| `node_editor_partial_planner` | 0.38 |
| `node_editor_generation_history` | 0.65 |
| `node_editor_generation_history_live` | 0.68 |
| `node_editor_visual_capture` | 1.74 |
| `node_editor_visual_missing_capture` | 0.87 |
| `node_editor_visual_missing_out` | 0.10 |
| `node_editor_visual_invalid_state` | 0.10 |
| `node_editor_models` | 4.74 |
| `node_editor_asset_picker` | 1.38 |
| `node_editor_resource_picker` | 0.99 |
| `node_editor_presentation_properties` | 0.87 |

## Sanitizers

ASan+UBSan and TSan did not run locally. Each needs two more full builds of
the editor tree and a serial run of 154 tests, which exceeds the memory and
time budget of this machine for one step. The `node-editor-sanitize` jobs in
`.github/workflows/native-graph-runner.yml` run the non-render tests under
both sanitizers on Linux. Their test step reports without failing the job.
Copy the findings of the first run here before A1 changes any code.
