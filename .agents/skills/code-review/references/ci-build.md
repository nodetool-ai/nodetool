# Tests, build and CI checklist

For every diff that adds or changes a test, a build file, a workflow, a check
tool, an agent-facing tool, or documentation. Each item here is a gap that an
earlier review of this repository found by hand.

## A new test is built and run in CI

A test that CI does not build or run protects nothing. For each new test file:

- **CMake**: the file belongs to a target, and `add_test` names it. The
  `add_test` target must be built by the build step that CI runs. A target
  under `add_subdirectory(... EXCLUDE_FROM_ALL)`, or one marked
  `EXCLUDE_FROM_ALL`, is not built by the default `cmake --build`. Its
  `add_test` then fails with "executable not found", or the test is never
  registered because the guard around it is off.
- `EXCLUDE_FROM_ALL` also hides install rules and dependent targets of the
  subdirectory. When a diff adds or removes it, list the targets that leave or
  enter the default build.
- Confirm registration with `ctest --test-dir <build> -N -R <name>` when a
  configured build exists. Otherwise trace the `CMakeLists.txt` chain from the
  project root to the test and name each `option()` or `if()` that guards it.
- **Workflow**: find the workflow under `.github/workflows/` that configures
  this project. Check its `paths:` filter includes the new directory, its
  configure step turns on the option that guards the test, and its `ctest`
  label filters (`-L`, `-LE`) select the test.
- **Selection**: `npm run test:affected:native -- --dry-run` and
  `npm run test:affected -- --dry-run` show whether the change selects the
  new test. A new project needs an entry where the selection scripts list
  projects.
- **TypeScript**: the file matches the workspace's Vitest or Jest include
  pattern. A new workspace has a `test` script, and Turbo and the harness
  [registry](../../../../packages/cli-harness/src/harness/registry.ts) reach it.
- A test gated by an environment variable or a `skip` is reported with the
  condition under which it runs.

## A new library or directory is covered

- A new native library is built by at least one CI job, on each platform the
  code claims to support. Check Windows and Linux when the author built on
  macOS only.
- A new library with threads or buffers runs under the sanitizer jobs.
- A new QML directory is in the `check_design.py` roots, and a new module is
  in the `check_dependencies.py` roots. See
  [native-cpp-qt.md](native-cpp-qt.md#layering-and-presentation).
- A new check tool is called from a workflow or from `npm run check`. Per
  [Claims, Checks, and Measurements](../../../../AGENTS.md#claims-checks-and-measurements),
  the author proves that the check fails on invalid input, and a file audit
  asserts that it inspected something.
- A new `AGENTS.md` has a sibling `CLAUDE.md` and a link from an existing
  `AGENTS.md`. Run `npm run check:agents-docs`.

## Each commit compiles alone

- Read the commits in order. A commit that uses a symbol, file or CMake target
  which a later commit adds does not compile alone. It breaks `git bisect` and
  the rule of one concept per commit.
- Check the cheap signals first: a header included before the commit that
  creates it, a call to a function whose signature changes in a later commit,
  a test added before its target.
- When a build exists and doubt remains, build the suspect commit in a
  scratch worktree. Otherwise report it as not verified.

## Tests drive input, not state

- A UI or interaction test drives the same path as the user: `QTest::mouseClick`,
  `keyClick`, a pointer event on the item, or `userEvent` in React. A test
  that calls the setter or writes the property, then asserts on that property,
  passes when the input handler is deleted. Report it with the handler it
  fails to cover.
- Ask of each new test: which line of the change, when removed, makes this
  test fail? A test with no such line cannot fail.
- A test that mocks the unit under review, or repeats its logic in the
  fixture, verifies nothing.
- A test of a virtualized view scrolls to the row first
  (`positionViewAtIndex`).
- No wall-clock sleep as synchronization. Wait on a signal or a condition
  (`QSignalSpy::wait`, `QTRY_COMPARE`, `findBy*`, `waitFor`).
- A bug fix ships with its reproduction.

## Screenshots show the settled state

- A screenshot or golden image taken while an animation, transition, async
  `Loader` or image decode is in progress shows an intermediate frame. It
  differs between runs and proves nothing about the final state.
- The capture code must wait for the settled state: the animation's `running`
  is false, the `Loader` status is `Ready`, the image status is `Ready`, and a
  frame has been rendered after that. A fixed delay is not a wait.
- Open the attached screenshots. Look for partial opacity, items in
  mid-motion, a visible placeholder or a busy indicator.
- GUI checks run offscreen (`QT_QPA_PLATFORM=offscreen`). A script that opens
  a visible window is a finding.

## Agent-facing tool output

Agents and scripts parse the output of chat tools, MCP tools, CLI `--json`
output and socket commands. A change to that output is a behavior change,
even when the diff presents it as a refactor.

- For each changed tool or command, compare the result before and after:
  field names, ID form (full or 12-character), ordering, error text, units,
  defaults, and fields that are now omitted.
- Enumerate the consumers: `rg` the field or command name across
  `packages/agents/`, `packages/system-skills/`, `native/`, tests and docs.
  Each consumer that reads the old shape is a finding.
- Tool descriptions, skills and docs that state the old behavior move in the
  same change.
- A new editing feature in a native app has a headless tool or socket command
  and a test that calls it.
- Resource IDs follow the
  [Resource ID Principles](../../../../AGENTS.md#resource-id-principles). An ID
  that crosses a boundary has a boundary test in the form the upstream side
  returns.

## Config and docs

- A `package.json` dependency change moves the lockfile with it. Mobile
  scripts use `npm --prefix mobile`, never `--workspace=mobile`.
- Generated files (price catalogs, protocol C++, anti-slop override blocks)
  change only through their generator. Check that the generator input changed
  too.
- A change that invalidates a documented command, rule or architecture
  statement updates the document in the same change.
- Prose follows [Writing Style](../../../../docs/WRITING_STYLE.md). User-facing
  copy also follows [Brand](../../../../docs/BRAND.md). Report forbidden
  expressions in changed lines and leave the full prose pass to `unslop`.
- A change to `scripts/bundle-backend.mjs`, native dependencies or lazy backend
  loads needs `npm run backend:smoke`.
