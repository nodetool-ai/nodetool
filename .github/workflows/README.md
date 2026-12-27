# CI Workflows

## Release rings

Release validation has three rings. A release progresses through the checks
listed below. The [production deploy guide](../../docs/docker-production-deploy.md)
describes the deployment gates.

- **Ring 0 — PR gate (minutes).** Runs on every pull request. Hermetic, no
  network. **Flake budget: zero** — a Ring 0 job that flakes is a bug in
  the job, not a reason to add `continue-on-error`.
- **Ring 1 — merge-to-main (tens of minutes).** Full hermetic suite across
  surfaces (kernel, WS server, e2e_runner browser). Gates deploy — a
  failure here blocks `fly-deploy.yml`/`web-deploy.yml`, it doesn't just
  inform them.
- **Ring 2 — release candidate (hours, per-OS).** Packed-tree smoke on
  win/mac/linux, mcpb smoke, updater assets, and the real-provider
  nightly against live APIs with a spend cap.

Everything outside the three rings — scheduled autofix agents, docs and
marketing site builds, packaging side-channels (AUR, Homebrew, Flatpak, EAS), and
one-off maintenance triggers — is **none/maintenance**: useful, but not
part of the release gate and not held to the Ring 0 flake budget.

The only required status check on pull requests is `Quality Gate (npm run
check) / quality` from `test.yml`. It reports on every pull request, whatever
its base branch, and on every merge queue entry, and it counts a leg skipped by
the diff plan as a pass. Do not mark
any other check required. The other pull-request workflows filter by path or
skip `merge_group`, so a required check from one of them never reports on a
diff outside its paths and blocks the merge.

When branch protection merges through the merge queue, set the repository
variable `MERGE_QUEUE` to `true`. Pull request runs then leave the legs in
`QUEUE_ONLY_LEGS` (`scripts/ci-plan.mjs`) to the queue's `merge_group` run,
which runs every leg its diff needs before anything reaches `main`. Leave the
variable unset while pull requests can merge without the queue, because those
legs would then run nowhere before the merge.

The browser suites in `user-journeys.yml`, `page-load-smoke.yml`, and
`e2e-runner.yml` run nightly and on dispatch, and on a pull request only when
the `browser-suites` label is added. None of them runs on a push to `main`. Their pull-request
trigger is `labeled` alone, so a PR without the label starts no run of them.
A new push to a labeled PR does not rerun them. Remove and re-add the label,
or dispatch the workflow on the PR branch. On pull requests they are advisory
and have no retry or `continue-on-error` escape hatch. Add the label to a PR
that changes those suites or the flows they drive. The same workflow's **`reliability-ring1`**
job runs on every push to `main` and remains the merge-to-main gate described
below.

The native workflows (`native-timeline.yml`, `native-ui-primitives.yml`,
`vst-host.yml`) run on a pull request only when it changes files under
`native/`, their own workflow, or their build scripts. The native timeline's
oracle and golden tests also compare against `packages/timeline`,
`packages/gpu`, and `packages/cli-timeline`. A change to those packages alone
does not start a native run on its pull request. The nightly
`native-timeline.yml` run tests `main` when a commit in the last day touched
them, and skips its build jobs otherwise. Dispatch the workflow on a branch to
test a reference change before it merges.

`native-ui-primitives.yml` runs its Python design, dependency and performance
checks for any `native/` change. Its Qt build legs on Linux, macOS and Windows
run only when the pull request changes `native/ui_primitives`, `native/chat`,
`native/model-picker`, `native/media-player`, `native/net`, `native/qt-bridge`,
`native/core`, the CI image or the workflow.

`native-graph-runner.yml` runs on a pull request or a push to `main` for its
native paths and for the backend files its tests read as contracts: the host
contract cases and fixtures in `packages/runtime-core`, the SQLite schema in
`packages/models`, `packages/models-core` and `packages/database-sqlite`, the
realtime audio node, and `packages/cli-workflow/tests/dual-cli-workflows*`.
On every `Release` run it runs the fast CLI parity tier: stream conformance
(`native/graph-runner/tools/conformance.mjs`), dual-CLI workflow parity
(`dual-cli-workflows.test.ts` comparing Node.js `nodetool workflows run` and
C++ `nodetool-graph-runner run`), and targeted Linux realtime-audio parity.
On nightly runs, manual dispatches, and pull requests labeled `full-matrix`,
the `Release` leg also runs the full parity tier: all-node parity
(`native/graph-runner/parity/run.mjs --check`) and all shipped example
workflows on the native CLI (`native/graph-runner/parity/examples.mjs --check`).
Other backend changes, such as `packages/protocol`, `packages/sdk` or the tRPC
routers, reach the runner through its guest bundle and the server that
`native/host` tests start. The Quality Gate's `native-guest-contract` selfcheck
builds the bundle on pull requests that change a package it contains, and the
nightly run tests `main` in full when a commit in the last day touched a
watched package. Dispatch the workflow on a branch to test such a change
before it merges.

Native builds go through sccache on the Cloudflare R2 bucket
`nodetool-ci-compiler-cache` (`.github/actions/native-compiler-cache`). Pushes
and same-repo pull requests write with `NATIVE_CACHE_R2_WRITE_KEY_ID` and
`NATIVE_CACHE_R2_WRITE_SECRET`. Scheduled runs and dispatches read with
`NATIVE_CACHE_R2_READ_KEY_ID` and `NATIVE_CACHE_R2_READ_SECRET`, an R2 token
with object read permission only. On Linux and macOS a local disk level sits in
front of R2 so that sccache can skip the preprocessor on a hit. Its
`preprocessor/` directory, which records the headers each file included, is
saved to the Actions cache by pushes and restored by every run. Without these
secrets, as in fork pull requests, the jobs fall back to ccache with the Actions
cache. Release builds (`native-timeline-release.yml`) disable compiler caching
for supply-chain isolation.

| Workflow | Purpose | Ring | Required today? |
|---|---|---|---|
| `test.yml` | Quality gate (typecheck, lint, tests) via `quality-checks.yml`, scoped to the legs the diff reaches; skipped for prose-only and marketing-only diffs. Runs for every pull request, including one stacked on another branch. A new push to a PR cancels that PR's running run. A push to `main` waits for the running `main` run instead of cancelling it, and diffs against the last `main` commit whose Test run passed. A nightly run and `merge_group` events are also wired | 0 | Required |
| `quality-checks.yml` | Reusable gate: a lint static leg (lint plus dependency guards) plus the TypeScript 6 build when manifests change, one shared build, and `built` legs chosen per diff (typecheck+parity+examples+packaged-backend smoke, plus the electron and mobile suites when the diff reaches them, the `test-packages-*` shards of the backend suite (the game suites run serially in their own, the websocket and agents suites in three each), three web Jest shards for the whole suite or for the related tests, and three harness gate shards). The shipped-workflow integration tests and the workflow-runner browser E2E share one runner here too, so their failures fail the required check. The `docker` leg builds the image, boots it, and loads the app in a browser when a diff changes the image's own files, and nightly. The macOS node catalog check runs when a diff reaches the catalog generator's inputs. CI installs no Blender, so the Blender render suites skip | 0 | Required (infra called by `test.yml`) |
| `page-load-smoke.yml` | Playwright: every route loads against a seeded backend. Nightly, dispatch, labeled PRs | 0 | Advisory on PRs with the `browser-suites` label |
| `e2e-runner.yml` | Browser-driven e2e_runner suite against the real backend stack. Nightly, dispatch, labeled PRs | 1 | Advisory on PRs with the `browser-suites` label |
| `docker.yml` | Build and push the GHCR image (main, `preview/**`, tags) | 1 | Required |
| `fly-deploy.yml` | **Deploy to Docker**: release the GHCR image to the production host over restricted SSH, gated on Docker + User Journeys succeeding for the same commit | 1 | Required |
| `web-deploy.yml` | Build the web app and deploy to Cloudflare Pages | 1 | Required |
| `user-journeys.yml` | `journeys`: Playwright journey suite nightly, on dispatch, and on pull requests with the `browser-suites` label (build a graph and run it, chat, mini app, library). `reliability-ring1` (on push to `main`, schedule, dispatch): full `reliability/journeys/*` suite on kernel+ws-server with `--diff`, plus one packaged-backend journey — gates `fly-deploy.yml` | 1 | `reliability-ring1` gates deploy; `journeys` advisory on labeled PRs |
| `release.yaml` | Electron desktop release: cross-platform signed artifacts, packed-tree smoke, a packed-backend reliability journey per OS, real-binary Electron launch smoke, updater assets | 2 | Required |
| `electron-native-smoke.yml` | Builds and stages Electron's native helpers (`nodetool-daemon` family, `NodeToolVstHost`, `nodetool-account-helper`), packs Electron unpacked (`--dir`), and runs `electron/scripts/smoke-electron-app.mjs` (manifest verification, real binary launch, daemon spawn, tRPC CRUD round-trip, zero-orphan teardown). Linux x64 on path-filtered PRs, full Linux/macOS arm64/Windows x64 matrix nightly and on dispatch | 2 | Advisory on PRs; nightly full matrix |
| `release-native.yml` | Native apps release on `native-v*` tags: the native timeline packages (`native-timeline-release.yml`) in their own GitHub release, never marked Latest | 2 | Required for its own release |
| `example-smoke-debug.yml` | Nightly + manual real-provider smoke via `nodetool debug` | 2 | Nightly (spend-capped), also dispatch-only |
| `agent-pr-report.yml` | Monthly table of opened, merged, and closed PRs and net lines per `agent:*` label | none/maintenance | n/a (report only) |
| `abstraction-improver.yaml` | Weekly agent flattens single-implementation interfaces, forwarding wrappers, re-export-only barrels | none/maintenance | Advisory (`continue-on-error`) |
| `abstraction-police.yaml` | Scheduled agent fixes layering violations found by `check:*` plus the import greps no script covers | none/maintenance | Advisory (`continue-on-error`) |
| `anti-slop-ratchet.yaml` | Daily agent drives anti-slop (rule, tree) pairs to zero, regenerates the enforced overrides, and proves the new ratchet can fail. Every fourth run takes a large pair instead of a nearly-done tree — this is where the app trees' `as any` and missing return types are worked, since `type-safety.yaml` folded into it | none/maintenance | Advisory |
| `app-build-eval.yml` | Nightly `app-build` eval suite; reports the one-shot rate, gates nothing | none/maintenance | Advisory (report only) |
| `aur-publish.yml` | Build, install and launch-test the `nodetool-bin` AUR package in Arch Linux on packaging PRs, then publish it after a stable release | none/maintenance | Required for its own job |
| `claude.yml` | Claude responds to `@claude` mentions and comments | none/maintenance | Advisory |
| `copilot-setup-steps.yml` | Environment setup for the Copilot coding agent | none/maintenance | n/a (setup only) |
| `crash-fuzzer.yaml` | Daily fuzz of `validate` / `jsscript validate` / `node run` over mutated documents; agent root-causes each crash or hang | none/maintenance | Advisory (`continue-on-error`) |
| `dead-code-cleanup.yaml` | Scheduled agent removes unused exports/imports/code | none/maintenance | Advisory (`continue-on-error`) |
| `code-health.yml` | Nightly and dispatch: every package suite with coverage in three shards, then `scripts/code-health.mjs report` measures cyclomatic complexity, coverage, CRAP and anti-slop findings per package. Writes the job summary and the dashboard artifact that `jekyll.yml` publishes at docs.nodetool.ai/code-health/ | none/maintenance | Advisory (report only) |
| `codeql.yml` | CodeQL for TypeScript and the workflow files on pull requests, pushes to `main`, and weekly | none/maintenance | Advisory |
| `dependency-audit.yml` | `scripts/check-npm-audit.mjs` on pull requests that change a manifest or lockfile (fails on an added high or critical advisory) and nightly (fails on any advisory `.github/npm-audit-allowlist.json` does not explain) | none/maintenance | Advisory; needs the npm registry, so it stays out of Ring 0 |
| `dependency-cleanup.yaml` | Weekly agent removes unused dependencies and moves misplaced ones. Version updates are Dependabot's | none/maintenance | Advisory (`continue-on-error`) |
| `docs-ci.yml` | Docs site build + internal link/image check on PR | none/maintenance | Required for `docs/**` |
| `docs-completeness.yaml` | Daily agent documents undocumented CLI commands, routes, env vars, packages | none/maintenance | Advisory |
| `docs-correctness.yaml` | Daily agent checks docs claims against the code and fixes stale ones | none/maintenance | Advisory |
| `docs-lint.yml` | Markdown lint on push/PR | none/maintenance | Required for `**/*.md` |
| `duplicate-unifier.yaml` | Scheduled agent merges duplicated implementations found by a sliding-window hash | none/maintenance | Advisory (`continue-on-error`) |
| `eas-build.yml` | Cloud-build the Expo app in `mobile/` on EAS | none/maintenance | Manual / tag-gated |
| `flaky-test-fixer.yaml` | Weekly agent root-causes flakes from CI re-run history and randomized repeat runs | none/maintenance | Advisory (`continue-on-error`) |
| `flatpak-ci.yml` | Build the Flatpak desktop package once a day and on dispatch | none/maintenance | Required for its own job |
| `genspend-pricing.yml` | Nightly GenSpend price sync; opens a PR when a price moved | none/maintenance | Advisory |
| `homebrew-cask.yml` | Audit, install, launch and zap-test the `nodetool` Homebrew cask on Apple silicon and Intel runners for packaging PRs and each stable release. Publishes nothing, since BrewTestBot bumps the cask in homebrew-cask | none/maintenance | Required for its own job |
| `internal-only-shipper.yaml` | Scheduled agent ships or deletes features gated to dev/internal builds | none/maintenance | Advisory (`continue-on-error`) |
| `issue-triage.yml` | Labels new issues, flags duplicates, requests repro details | none/maintenance | n/a (read-only) |
| `jekyll.yml` | Build and deploy the docs site to GitHub Pages on pushes to `main` that change `docs/`, and after each successful `code-health.yml` run on `main`. Every deploy adds the latest code-health dashboard under `/code-health/` | none/maintenance | Required for docs deploy |
| `logic-bugfixer.yaml` | Scheduled agent models the decidable functions of one module, enumerates their inputs, and fixes divergences with a reproduction | none/maintenance | Advisory (`continue-on-error`) |
| `logic-simplifier.yaml` | Scheduled agent simplifies the convoluted functions of one branch-dense module | none/maintenance | Advisory (`continue-on-error`) |
| `marketing-ci.yml` | Typecheck/lint/build/Playwright smoke for the marketing site; deploys to Cloudflare Workers on push to main | none/maintenance | Required for `marketing/**` |
| `model-watch.yml` | Weekly scan for new/changed provider models, files issues | none/maintenance | n/a |
| `mutation-changed.yml` | Daily `nodetool-mutator` on the functions that commits merged to `main` since the last successful scheduled run add or rewrite in the mutation-tested packages; lists survivors | none/maintenance | Advisory |
| `mutation-testing.yaml` | Weekly, differential `nodetool-mutator` report over the mutation-tested packages | none/maintenance | Advisory |
| `opencode.yml` | Interactive assistant on `/oc` comments | none/maintenance | Advisory |
| `performance-optimization.yaml` | Weekly agent fixes React perf issues (memo, selectors) | none/maintenance | Advisory (`continue-on-error`) |
| `publish.yaml` | Publish npm packages on a `v*` tag or manual dispatch, or resume a published release | none/maintenance | Required for its own job |
| `daemon-packages.yml` | Build the core native daemon family (`nodetool-daemon`, `nodetool-scheduler`, `nodetool-migrate`, `nodetool-realtime`, `nodetool-mcp-relay`) as `@nodetool-ai/daemon-<target>`, install it and smoke-test all bundled binaries through `@nodetool-ai/daemon-client`. Called by `publish.yaml` and `packed-core-cli.yml`, and run on pull requests that change daemon packaging | none/maintenance | Required for its own job |
| `native-service-packages.yml` | Build the consolidated `@nodetool-ai/native-runtime-<target>` family (`nodetool-graph-runner` + `timeline-document-service` sharing one `lib/` directory, with LGPL FFmpeg and minimal `vips`), generate third-party notices, install the packed packages, and smoke-test both binaries. Called by `publish.yaml` | none/maintenance | Required for its own job |
| `packed-core-cli.yml` | Install the core-only CLI tarballs and verify workflows, MCP, HTTP startup, codecs and dependency isolation. On pull requests that change a manifest, the lockfile or the packing scripts, and on every push to `main` that changes `packages/**` | 2 | Required for its own job |
| `quality-assurance.yaml` | Daily agent fixes failing typecheck/lint/tests on `main` | none/maintenance | Advisory (`continue-on-error`) |
| `quality-guard.yml` | Reusable pre/post quality-gate wrapper. No workflow calls it | none/maintenance | Unused |
| `screenshots.yml` | Capture and commit documentation screenshots | none/maintenance | Manual |
| `chat-history-performance.yml` | Deterministic Playwright chat-history virtualization regression | 0 | Required when chat-history code changes |
| `security-audit.yaml` | Weekly agent audits one attack-surface area (HTTP auth, URL egress, sandbox, file paths, Electron IPC, secrets), requires a failing test per finding, and files exploitable ones as draft security advisories. Needs the `SECURITY_ADVISORY_TOKEN` secret | none/maintenance | Advisory |
| `seo-seed.yml` | Seed SEO showcase assets via generation providers | none/maintenance | Manual |
| `shipped-feature-inliner.yaml` | Weekly agent inlines flags whose feature has fully shipped | none/maintenance | Advisory (`continue-on-error`) |
| `test-coverage.yaml` | Weekly agent adds tests for uncovered code | none/maintenance | Advisory (`continue-on-error`) |
| `ui-primitives-compliance.yaml` | Scheduled agent migrates raw MUI imports to `ui_primitives/`, fixes hardcoded design tokens | none/maintenance | Advisory (`continue-on-error`) |
| `useless-test-pruner.yaml` | Scheduled agent deletes or strengthens tests proven unable to fail under mutation | none/maintenance | Advisory (`continue-on-error`) |
| `workflow-example-validation.yaml` | Weekly `nodetool validate` + repair of shipped example workflows | none/maintenance | Advisory (`continue-on-error`) |

F2 wires this table into the actual gates:

- **Ring 0**: `quality-checks.yml`'s `built` matrix runs `npm run
  reliability:ring0` (in the `bundle` leg) over the five journeys that exist
  under `reliability/journeys/` — linear-text-pipeline, fan-out-fan-in-dag,
  error-in-one-branch, mid-run-cancel-node, mid-run-cancel-streaming
  (journeys 1/3/6a/6b/13) — on the kernel surface, strict lifecycle mode
  always on (`reliability/harness/src/drivers/kernel.ts` passes
  `strict: true`, forwarded end-to-end via a new
  `ExecutionSessionOptions.strict` → `WorkflowRunnerOptions.strict`). Journey
  14 (malformed-protocol) has no harness journey directory yet — that
  coverage lives as `packages/websocket` tests. The leg counts toward the
  aggregate `quality` job like every other one.
- **Ring 1**: `user-journeys.yml` gained a `reliability-ring1` job (`npm run
  reliability:ring1 -- --packaged`) — every journey's cross-surface diff
  (kernel oracle vs. ws-server, `--diff`) plus one packaged-backend journey
  (linear-text-pipeline against a freshly staged `server.mjs`, the same
  staging `backend:smoke` uses). It runs on push to `main`, on the existing
  nightly schedule, and on dispatch, and is never `continue-on-error` — a
  failure fails the workflow run outright. `fly-deploy.yml` now
  workflow_run-triggers on both `docker.yml` and `user-journeys.yml`
  completing. Its `gate` job reads both workflows' conclusion on the
  triggering commit once and never waits: when one has not finished, it
  exits without deploying, and that workflow's own completion runs the gate
  again. Releases run serially with `cancel-in-progress: false`, so a later
  event cannot interrupt a draining replica. The host rechecks the release
  gates. Because the gate reads a per-commit conclusion,
  `user-journeys.yml` does not cancel superseded runs on `main` — a run
  cancelled by the next merge would read as "Ring 1 failed" and block the
  release. And when the gate sees a commit `main` has already moved past, it
  skips the deploy instead of failing: that commit's image is not what anyone
  is releasing.
- **Ring 2**: `release.yaml` gained a per-OS "Reliability Ring 2
  packed-backend journey" step right after each OS's existing smoke-boot
  step, running linear-text-pipeline against that OS's packed backend
  (`scripts/reliability-packed-journey.mjs`) — same packed tree, same
  candidate-search pattern as the smoke-boot step. `example-smoke-debug.yml`
  is promoted from dispatch-only to a 04:15 UTC nightly (still keyless/local
  today, so no real spend yet — its header comment requires an explicit
  per-run cost budget on any future paid-model addition).

## Documentation-only pushes

A change to prose runs no code CI. Most workflows already carry a `paths`
filter that prose cannot match. `test.yml` cannot: its `quality` job is a
required status check, and a path-filtered required check is left Pending
forever on a push that matches nothing. So it triggers on every PR and decides
inside: a `changes` job classifies the diff, and the gate, the integration
tests and the browser E2E job skip when nothing but prose changed. A skipped
job counts as a pass for a required check, so the check still lands.

The prose set is `docs/**`, the Markdown at the repo root, `AGENTS.md` and
`CLAUDE.md` anywhere, and the Markdown under `.github/`. Markdown that code
reads at run time is deliberately outside it — a shipped skill's `SKILL.md`
under `packages/system-skills/` selects the agents suites, and a package
`README.md` runs the full gate.

It fails safe in both directions: the filter step is `continue-on-error` and
its output falls back to "there is code here", and the legs skip only on an
explicit "prose only", so a `changes` job that never reported runs everything.

Prose still gets its own checks: `docs-lint.yml` on any `**/*.md` (link check
and `check-agents-docs.mjs`), and
`docs-ci.yml` (site build plus link check) on `docs/**`.

## Stacked pull requests

`test.yml` has no `branches` filter on `pull_request`, so a pull request whose
base is another branch runs the same gate, with the same job names, as one
into `main`. The plan diffs against the base branch, so the legs test the
stacked change alone.

- A push starts one `Test` run for each pull request the branch heads. A push
  to a base branch starts no run for the pull requests stacked on it.
- Retargeting starts no run, because the trigger uses the default activity
  types and those leave out `edited`. When the parent merges and GitHub
  retargets the pull request to `main`, the required check from the run
  against the old base is still on the head commit. Branch protection reads
  it by name and commit, so the check is not left pending. Merge
  `origin/main` and push to test against `main` itself.
- Do not add `edited` to the trigger. A title or description edit would then
  start a run in the pull request's concurrency group and cancel the gate.

`packed-core-cli.yml` used to run a second copy of the gate's suites for
stacked pull requests, because they had no `Test` run. Its `verification`
matrix now runs on manual dispatch only.

## Superseded and stuck runs

A new push to a pull request cancels the pull request's running `Test` run.
GitHub evaluates the `if` of every running job again when a run is cancelled
and keeps a job whose `if` is still true. The job in `test.yml` that calls
`quality-checks.yml` therefore uses `if: ${{ !cancelled() }}`, never
`always()`. With `always()` every leg of a superseded run ran to its end, and
the new run waited in the concurrency group for the last of them: in 14 of 17
superseded runs sampled, no job was cancelled and the next run started 6 to 25
minutes late. `scripts/__tests__/ci-runner-demand.test.mjs` pins the
expression. The aggregate `quality` job inside the gate keeps `always()`, so
a failed leg still fails the required check.

A leg whose runner stops reporting does not answer a cancel. It holds the
run, and the concurrency group, until its `timeout-minutes` plus about ten
minutes. The `test-packages-nodes` leg did this in 4 of 222 runs. Each leg
therefore carries its own `timeout` in the leg list, about twice its 95th
percentile, where every `built` leg used to share 45 minutes. Each
`harness-gate` shard gets 50 minutes (three parallel shards). Raise a leg's
timeout when its suite grows, and measure before you do:

```bash
gh api "repos/nodetool-ai/nodetool/actions/runs/<run id>/jobs?per_page=100" \
  --jq '.jobs[] | [.name, .conclusion, .started_at, .completed_at] | @tsv'
```

If a run still does not end after a cancel, force it:
`gh api -X POST repos/nodetool-ai/nodetool/actions/runs/<run id>/force-cancel`.

Each leg is its own check, so a broken push shows red before the run ends:
`lint` reports about seven minutes after the push. To stop waiting at the
first failure, watch with `gh pr checks <number> --watch --fail-fast`.

## Legs chosen per diff

`test.yml`'s `changes` job runs [`scripts/ci-plan.mjs`](../../scripts/ci-plan.mjs)
`plan` over the diff and passes the JSON it prints to `quality-checks.yml`.
That workflow's own `changes` job filters its leg list by the plan and hands
the result to the `static` and `built` matrices, so a leg the diff cannot
reach never takes a runner. GitHub cannot drop a static matrix entry by
expression, which is why the leg list lives in that job as data.

The planner reuses `buildPlan` from `scripts/test-affected.mjs`, the mapping
`npm run test:affected` applies locally. Its rules are pinned by
`scripts/__tests__/ci-plan.test.mjs`:

- A changed file outside every workspace that is not documentation, or a
  change to the gate itself (`test.yml`, `quality-checks.yml`,
  `.github/actions/`, the two planner scripts), runs every leg.
- The backend suite runs in these `test-packages-*` shards: `websocket`,
  `agents`, `nodes`, `game`, `cli` (the CLI packages and the reliability
  harness), `engine` (runtime, models, execution, kernel, node-sdk, protocol)
  and `core` (everything else, plus the two root-level suites). `cli` and
  `engine` were part of `core`, which took about twice as long as any other
  leg. `scripts/__tests__/test-packages-shards.test.mjs` checks that the
  shards' filters put every package in exactly one of them.
- The websocket and agents suites each run as three vitest `--shard` legs.
  The agents suite runs one test file at a time, and its sequencer
  (`packages/agents/tests/_helpers/weighted-shards.ts`) assigns the files by
  the durations in `tests/shard-seconds.json`, because vitest's split by file
  count put the three longest files in one shard. A file without an entry is
  still assigned to a shard.
- The `nodes` shard runs four packages at a time, one for each core of the
  runner. Without a limit Turbo ran up to ten at once, each with a vitest
  worker per core, and tests failed against wall-clock timeouts.
- Each `test-packages-*` shard runs when the diff affects a package in its
  slice, and applies Turbo's `--affected` inside it when the plan's
  `turbo_affected` is true. Turbo attributes a file outside every workspace
  directory to the root, which no package depends on, so for such a diff
  `--affected` would select no task and the shard would pass without testing
  anything. That covers every full plan and the directories a workspace owns
  from outside (`EXTRA_WORKSPACE_PATHS` in `packages/cli-harness/src/affected/affected.ts`:
  `reliability/journeys`, `packages/system-skills`, `packages/sandbox-packs`).
  The shard then runs its whole slice, and turbo's task hashes decide what
  reruns. Each owner lists its directory in its `test` inputs in `turbo.json`.
- Web runs three `--shard`ed Jest legs when a package it depends on changed,
  three `--findRelatedTests` legs with the same `--shard` split when only
  files under `web/src` changed (test setup and `__mocks__` excepted), and
  nothing otherwise. One related-tests leg ran about 940 suites for a change
  to a widely imported file and took longer than the full suite's shards.
  Electron and mobile share one leg that runs the step `buildPlan` chose for
  each.
- Integration tests run when the diff reaches `base-nodes`, the
  workflow-runner browser suite when it reaches `workflow-runner`, and the
  TypeScript 6 build when a manifest, tsconfig, lockfile or `.nvmrc` changes.
- The `docker` leg runs when the image's own files change, never on push.
- The macOS node catalog check runs when the diff reaches an input of the
  catalog generator (`reachesNodeCatalog` in `scripts/ci-plan.mjs`): a pack
  the generator imports or a package it depends on, `node-sdk`, the catalog
  package, a pack's or the CLI's `package.json`, or the generator's own
  files. The Linux check runs in the `typecheck` leg of every run. A diff
  that reaches none of these inputs cannot change the generated bytes, and
  the leg waited up to 15 minutes for one of the few macOS runners.
- The `typecheck` leg runs when the diff reaches a workspace or a file
  outside `TYPECHECK_FREE` in `scripts/ci-plan.mjs`: native code, the
  marketing site, `.agents/`, `scripts/finetune/`, the script suites and the
  backlog lint configs. None of its steps reads those files.
- The `harness-gate` legs run as three parallel `--shard` legs (`--shard 1/3`,
  `2/3`, `3/3`) when `nodetool harness gate` would do something with the diff
  (`harnessGateNeeded`): run a cheap selfcheck that is not suite-only, fail on
  a code file no surface claims, or compare a changed capability table.
  Otherwise the gate printed an empty plan and passed after about five minutes
  of install and dist download. The planner loads the registry from source
  with Node's type stripping, so the `changes` job still needs no install.
  `skip-tests` turns the legs on, since it then passes `--include-suites`.
- The `build` job runs only when a `built` leg runs. A diff of native code,
  workflow files or lint configs runs `lint` and, when a selfcheck covers it,
  the harness gate.

The base commit is the PR base, the merge group base, or the commit before a
push. Pushes to `main` therefore test only their own diff, and they are never
cancelled by the next push, because a cancelled run would leave its commit
untested. The nightly scheduled run has no base and runs every leg in full,
including the docker smoke test, the TypeScript 6 build and `harness gate
--all`. An empty plan, from a planner that failed, also runs every leg.

The web shards restore a Jest transform cache (`.jest-cache`) and save it only
off pull requests, so PR commits do not evict the dependency and build caches.

## marketing/ is scoped out of the gate

The repo is three npm projects, not one: the root workspace, `mobile/` and
`marketing/`, the latter two with their own lockfiles and their own installs.
Only one of the three is actually separable, and the gate now reflects that.

`test.yml`'s `changes` job emits a `shared` output beside the prose one, and
`quality-checks.yml` takes it as the `shared` input. It is false only for a
diff confined to `marketing/**` (plus that workflow's own file), and then every
leg inside the gate skips — the same mechanism, and the same fail-safe reading,
as `docs-only`. `integration` and `workflow-runner-e2e`, which also live in the gate, skip with it. Before
this, a one-line marketing copy change built ~55 backend packages, typechecked
three apps, ran every suite, built the container image and drove two browser
E2E jobs.

The edge back the other way is wired in too, so "separate" never means "stale":
three of `marketing-ci.yml`'s steps check committed generated files against
data in `packages/`, so `packages/base-nodes/nodetool/examples|assets/`
`nodetool-base/**` and `packages/*-nodes/src/*-manifest.json` are in that
workflow's `paths`. Without them a PR editing an example workflow or a provider
manifest landed green and left the site's generated files stale.

### Why mobile/ is not scoped out

`mobile/` looks equally separable and is not. Its typecheck imports the
AppRouter type from `@nodetool-ai/websocket/trpc` — a package that is not a
mobile dependency at all — and `@nodetool-ai/protocol`; both resolve through
the root `node_modules` symlinks to those packages' built `dist`. Only the four
packages `mobile/tsconfig.json` path-maps (`app-runtime`, `timeline`, `gpu`,
two `protocol` subpaths) are read as source. So `typecheck:mobile` needs the
full package build, and it stays inside the `built` legs.

An attempt to split it into its own job was reverted: with the shared package
dist downloaded it still failed on `@nodetool-ai/protocol` exports
(`Shot`, `ShotStatus`, `TRPC_MAX_BATCH_SIZE`, `processingMessageSchemas`) that
the `built` legs resolve fine, and the cause was not identified — the split job
restored a byte-identical `mobile/node_modules` cache and ran the identical
command. Making mobile genuinely separable means changing how it resolves
those two packages, not how CI is wired.

Note a latent fragility found along the way, not fixed here: the mobile
typecheck's green depends on `mobile/node_modules` coming from the CI cache,
where `npm ci` is skipped. A cold cache installs `@nodetool-ai/protocol` from
the registry at 0.7.0-rc.11, which shadows the workspace copy and is stale
enough to fail the typecheck with exactly the errors above. A cache miss on
`mobile/package-lock.json` would therefore turn the `typecheck` leg red on
main.

Within the root workspace the backend suite still prunes itself: on PRs each
`test-packages-*` shard runs `turbo run test --filter=<its slice> --affected`,
so only packages the diff changed and their dependents are tested, and a shard
the diff cannot reach finishes in setup time. The shards call `turbo` directly.
`npm run test:packages -- --affected` would append the flag to the end of the
script string, and when that script ended in `&& npm run test:scripts` the flag
went to that command and turbo ran the whole suite on every PR. The script now
runs turbo last so the appended flag reaches it, and the workflow does not rely
on that.

Across runs, each shard also restores and saves a `test-results-<shard>-*`
cache: the turbo cache entries written during the run (test tasks, tens of KB
each), layered onto `.turbo/cache` before the run and collected from it after,
with entries older than two weeks dropped. The per-SHA `turbo-*` cache the
`build` job saves holds build tasks only (restore-only legs never save), so
before this a test task was a cache miss on every commit. With the test archive
layered on top, a package whose inputs and dependency builds are unchanged
replays its last pass. `--affected` prunes first, so this mostly pays in the
nightly full run. The archive is kept apart from
`.turbo/cache` itself because that directory also holds the ~650 MB of restored
build outputs, and every shard saving it per commit would evict the
node_modules and build caches from the repository's 10 GB.

## Scheduled agent workflows

Every scheduled workflow that runs the Claude action and opens PRs follows one
shape. `.github/tests/agent-workflows.test.mjs` enforces it in the `lint` leg of
`quality-checks.yml`.

- **Preflight job.** `.github/scripts/agent-preflight.mjs` runs before any
  install. It creates the `agent:<workflow>` label and skips the run when one of
  the routine's PRs is still open. It also lists the files the routine's PRs
  changed in the last 30 days. A routine's PRs are the ones with its label, plus
  Claude-authored PRs whose title matches `TITLE_PATTERN`, which covers PRs
  opened before the labels existed. A manual dispatch runs even when a PR is
  open.
- **Impact ranking.** Every routine except quality-assurance runs
  `.github/scripts/agent-impact.mjs` before the agent starts. It writes
  `$RUNNER_TEMP/agent-impact.md`: the areas and files maintainers committed to
  most in the last 90 days (no bot commits, tests or docs) and the open issues
  filed by an owner, member or collaborator. Issues from other authors are left
  out, and the file and the policy both tell the agent that issue text is
  untrusted data, because the routines hold write tokens.
  The agent reads [`.github/agent-routines.md`](../agent-routines.md), ranks its
  scan's candidates by those signals, fixes every instance of the theme in the
  module it picks, and opens the PR body with an Impact section. Prompts carry
  no file or item caps. One theme per PR sets the size.
- **Recently changed files.** Routines that pick one target per run
  (logic-simplifier, logic-bugfixer, duplicate-unifier, abstraction-improver,
  abstraction-police, performance-optimization, test-coverage,
  ui-primitives-compliance, useless-test-pruner) get the list at
  `$RUNNER_TEMP/agent-recent-files.txt` and are told to leave those files alone.
  logic-simplifier also drops them from its hotspot scan. Without this, a
  deterministic scan picks the same function every night.
- **Setup.** `./.github/actions/setup-build` installs dependencies with
  `cache: read-only`: the job restores the shared `node_modules` and Turbo
  caches but never saves one, so a model-run command cannot plant a tree that
  a deploy or another job restores. Release, publish, and deploy jobs use
  `cache: off`.
- **No full suites around the agent.** The PR's own CI is the gate. A
  typecheck, lint, and test run on the runner before and after the agent
  doubled the run time and checked the runner's checkout, not the pushed
  branch. The agent still runs the checks named in its prompt.
- **Labels and self-review.** The agent opens its PR with
  `--label agent:<workflow>`. Before opening it, the agent applies the
  `code-review` skill to its own diff and lists findings it did not fix under a
  Self-review heading.
- **Outcomes.** `agent-pr-report.yml` reports merge rate and net lines per
  label each month. Use it to decide whether a routine still pays for itself.

## The CI image

The Linux Node and TypeScript jobs run in a prebuilt container,
`ghcr.io/nodetool-ai/nodetool-ci`, so none of them runs `apt-get`. Each
workflow's `ci-image` job calls `ci-image.yml`, which builds the image when
`docker/ci/` changed and otherwise finds it published. The Linux legs of the
native C++ workflows use a second image, `nodetool-ci-native`, built the same
way from `docker/ci-native/`. See
[docker/ci/README.md](../../docker/ci/README.md) for the tag scheme, the
container options, and the jobs that still run on the bare runner.

## Manual Trigger

```bash
gh workflow run security-audit.yaml -f area=sandbox
gh workflow run dependency-audit.yml
gh workflow run quality-assurance.yaml
gh workflow run dead-code-cleanup.yaml
gh workflow run performance-optimization.yaml
gh workflow run dependency-cleanup.yaml
gh workflow run test-coverage.yaml
gh workflow run ui-primitives-compliance.yaml
gh workflow run workflow-example-validation.yaml
gh workflow run docs-correctness.yaml
gh workflow run docs-completeness.yaml
gh workflow run crash-fuzzer.yaml
gh workflow run internal-only-shipper.yaml
gh workflow run logic-simplifier.yaml
gh workflow run logic-bugfixer.yaml
gh workflow run duplicate-unifier.yaml
gh workflow run useless-test-pruner.yaml
gh workflow run shipped-feature-inliner.yaml
gh workflow run flaky-test-fixer.yaml
gh workflow run abstraction-improver.yaml
gh workflow run abstraction-police.yaml
gh workflow run anti-slop-ratchet.yaml
gh workflow run agent-pr-report.yml
gh workflow run example-smoke-debug.yml
gh workflow run user-journeys.yml
```

## Publish a new package name

npm accepts a trusted publisher only for a package that exists, so `publish.yaml`
cannot create one. An npm organization owner publishes a placeholder once per
name, before the first release that contains it. For every native service host
and platform package (defined in `scripts/release/native-services.mjs`), with
npm 11.15 or later:

```bash
npm login
node --input-type=module -e '
import { NATIVE_SERVICES, servicePackageName, supportedTargets } from "./scripts/release/native-services.mjs";
const entries = [{ name: "@nodetool-ai/service-runtime", license: "MIT" }];
for (const s of NATIVE_SERVICES) {
  entries.push({ name: s.hostPackage, license: "MIT" });
  for (const t of supportedTargets(s)) {
    const [os, cpu] = t.split("-");
    entries.push({
      name: servicePackageName(s, t),
      license: "AGPL-3.0-only",
      os: [os],
      cpu: [cpu],
      ...(os === "linux" ? { libc: ["glibc"] } : {})
    });
  }
}
for (const entry of entries) console.log(JSON.stringify(entry));
' | while read -r manifest; do
  name=$(node -e 'console.log(JSON.parse(process.argv[1]).name)' "$manifest")
  if ! npm view "$name" version >/dev/null 2>&1; then
    dir=$(mktemp -d)
    node -e 'const m = JSON.parse(process.argv[1]); console.log(JSON.stringify({ ...m, version: "0.0.0" }, null, 2));' "$manifest" > "$dir/package.json"
    npm publish "$dir" --access public
    rm -rf "$dir"
  fi
  npm trust github "$name" --file publish.yaml --repo nodetool-ai/nodetool --allow-publish --yes
done
```

Then enable **Allow npm dist-tag** in the trusted publisher settings of each
package on npmjs.com, because the release moves its tags from `staging`.
A release with a name that is missing on npm fails before the CLI is published.

## Recover a published release

If `publish.yaml` published its entire cohort but failed during verification
or promotion, resume from the original run:

```bash
gh workflow run publish.yaml --ref main \
  -f version="<version>" \
  -f resume_original_run_id="<original-run-id>"
```

A prerelease resumes from its original dispatch. A stable release resumes from
the push of its own `v<version>` tag, and the version must match that tag.

The original run must have passed packing, both packed CLI smokes, and
publication. Recovery restores its exact published tarballs after checking
their integrity and provenance against the original source commit, ref, run,
and attempt. It reads the catalog from the verified original artifact and runs
the ordinary staging checks before promoting the CLI last. Recovery does not
rebuild, repack, or publish package versions.

Registry reads use exact-version metadata and share a bounded readiness
deadline. When a version is still missing at the deadline (a transient 404,
429 or 5xx, or a timeout), `promote-staging.mjs` waits five minutes and runs
the whole verification again over the same staged artifacts, up to three
passes, before it fails. Integrity, provenance and authorization failures stop
verification at once. A run that still fails needs the manual recovery above. The trusted
publisher still needs dist-tag permission for every package in the cohort.
