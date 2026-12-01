# Native QML apps: MVP plan

The MVP answers one question: can an agent write, check and repair a useful
QML app against NodeTool's existing native QML modules, with no human code
edits? Nothing else in the [full plan](full-plan.md) is built until the answer
is yes. The [vision](vision.md) says why this matters.

## The MVP

One pull request adds `native/app-host/` with five deliverables. It needs no
backend, no workflow runtime, no packaging and no new design system.

| # | Deliverable | What it is |
|---|---|---|
| D1 | `nodetool-app-host --app <dir>` | A small Qt Quick executable that loads `<dir>/Main.qml` from disk. It links the existing `NodeTool.UiPrimitives`, `NodeTool.Media` and `NodeTool.MediaPlayer` modules. Start from [`native/ui_primitives/gallery/main.cpp`](../../../native/ui_primitives/gallery/main.cpp). |
| D2 | `Workflow` QML type | One type in a new `NodeTool.App` module: `inputs`, `status`, `progress`, `outputs`, `error`, `run()`, `cancel()`. In the MVP it plays a scripted fixture file: queued, progress steps, then outputs or an error. It runs no workflow. |
| D3 | Three app components | `RunBar` (run, cancel, progress, retry), `PromptComposer`, and `MediaStage` (shows an image, video or audio output and keeps the last good one on failure). Built only from `Ui.*` primitives and tokens. |
| D4 | `check-app` script | One script that runs qmllint, loads the app offscreen and writes a screenshot. It prints one JSON result: lint findings and engine warnings with `file`, `line`, `column` and `message`, plus the screenshot path. Exit code 0 means clean. |
| D5 | Catalog and example | One Markdown file that lists every importable type with its properties and the QML rules, plus one hand-written example app. |

An app in the MVP is a folder:

```text
shot-desk/
  Main.qml
  components/      # optional
  fixtures/        # scripted workflow results
```

There is no manifest.

### QML rules in the catalog

- Qt 6 imports without versions: `import QtQuick`, `import QtQuick.Layouts`,
  `import NodeTool.UiPrimitives as Ui`, `import NodeTool.App`.
- Layouts for structure. No `anchors` on items inside a layout.
- Design tokens for every size, color, duration and font. No literals.
- Typed properties, so qmllint catches mismatches.
- An `objectName` on every interactive item.

### Not in the MVP

Each of these waits for the gate. If the agent cannot write clean QML against
a fixture, none of them matter.

- Real workflow runs, the graph runner, provider calls, keys
- A server, backend discovery, auth
- App state persistence, schema versions, migrations, rollback
- Opening native editors
- Hot reload, recovery view, URL and import guardrails
- Undo, asset picker, agent chat panel
- `manifest.json`, bundled workflows and operations, install, launcher,
  sharing

## The experiment

A coding agent gets the catalog, the example app and the `check-app` script,
and nothing else. It may not read `native/` sources or edit C++.

**Generate.** Three prompts, three runs each, nine runs in total. Each run
starts from an empty folder and ends when `check-app` exits 0 or after 10
check calls.

1. Product shot desk: a prompt, a style choice, a reference image, and a stage
   that shows the result.
2. Voiceover sketchpad: script text, a voice choice, a speed slider, and an
   audio result with playback.
3. Shot reviewer: a list of generated clips, one selected in a video stage,
   with a retry for the selected clip.

**Repair.** For each of the nine apps, a script injects one defect and the
agent must fix it within 5 check calls. The defects rotate: a QML syntax
error, a property that does not exist on a kit type, and content that
overflows the window at 900 px width.

**Pass line.** All three must hold:

- At least 7 of 9 generation runs end clean within the cap, with no human
  edit.
- At least 7 of 9 repairs succeed within the cap.
- The product owner opens the apps and marks at least 2 of the 3 app types as
  "I would use this".

**Record for every run:** check calls to green, each diagnostic by class (Qt 5
syntax, unknown type or property, layout conflict, token rule, binding loop),
wall time and model usage. The classes decide what the kit and the catalog
need next.

The third criterion is a judgment call on purpose. An app can pass lint and
still be a tool nobody wants.

Open inputs: the model the agent runs on, and whether the three prompts are
tools the product owner wants. Both are set before the experiment starts.

## Repo facts the implementer must use

- Qt 6.12, C++20, CMake and Ninja, one CMake project per folder under
  `native/`.
- [`native/AGENTS.md`](../../../native/AGENTS.md) is binding: ownership,
  declared thread affinity, no raw `this` in deferred lambdas, and clean
  ASan, UBSan and TSan runs.
- The design system is `NodeTool.UiPrimitives` with `Ui.Theme`, `Ui.Metrics`,
  `Ui.Typography` and `Ui.Icons`. Do not create tokens, a theme or an icon
  provider. The [native design](../../../native/ui_primitives/DESIGN.md) and
  `check_design.py --strict` apply to the three new components.
- Link the design system with `nodetool_use_ui_primitives(target)`, and the
  other two modules through their static plugins.
- Offscreen runs use `QT_QPA_PLATFORM=offscreen QT_QUICK_BACKEND=software`, as
  the chat and gallery tests do.
- `nodetool app` and `nodetool apps` belong to the mini app harness. The MVP
  adds no CLI command, only the script.
- `@nodetool-ai/app-runtime` is a TypeScript library for mini app documents.
  The MVP does not touch it.

## Instructions for the implementation agent

1. Build D1 to D5 in `native/app-host/` and nothing from "Not in the MVP". If
   a deliverable seems to need one of those items, stop and report.
2. Before writing code, confirm in a short note that the host can import the
   three existing modules from QML loaded off disk, and that qmllint resolves
   them. This is the only technical unknown in the MVP.
3. Write the example app by hand first. If it needs a component outside the
   three listed, report that instead of adding it.
4. Run the experiment as specified. Report the nine generation results, the
   nine repair results, the diagnostic classes and the screenshots.
5. Recommend go or no-go against the pass line. Do not start Phase 1 of the
   full plan.
