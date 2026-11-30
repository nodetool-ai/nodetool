# Provisional M1: headless core

M1 proceeds provisionally with explicit authorization to work before M0's
hardware gate is satisfied. This is an implementation-order exception, not
an acceptance of unmeasured behavior. The
[implementation plan](../../docs/plans/graph-runner-realtime-issues.md)
still defines the work packages and their exit evidence.

The user authorizes independent work to proceed with explicit deferrals.
Use the [scoped M1 progress gate](../../docs/plans/graph-runner-realtime.md#152-provisional-m1-progress-gate)
and keep every missing requirement in the [acceptance ledger](#deferred-acceptance-work).
No unfinished issue or milestone is closed by a deferral.

This work was originally stacked on
[M0 PR #7445](https://github.com/nodetool-ai/nodetool/pull/7445).
Integration proceeds in that order: merge M0, then retarget and merge
[M1 PR #7471](https://github.com/nodetool-ai/nodetool/pull/7471) into main.
Merging the implementation does not close unfinished acceptance requirements.
M0 merged as `634a251bc1` after its combined CI passed. M1 now targets main.

## Current M1 acceptance evidence

The acceptance review at `b9cd13af71` confirms the scoped offline evidence below.
The [standalone realtime run](https://github.com/nodetool-ai/nodetool/actions/runs/43527502752)
passes core Release, ASan/UBSan and TSan, offline Release and ASan/UBSan,
and the pinned Wasm/browser checks. Its offline jobs each execute every required
CTest entry, the five-plan CLI matrix and compiler render/audio/control/PCM references.
The [full graph-runner run](https://github.com/nodetool-ai/nodetool/actions/runs/43527502641)
passes all 65 CTest entries and the same CLI matrix in Release, ASan/UBSan and TSan.
These results include retention/resize, readback pressure and damper fixtures.

| Scoped requirement | Reproduction and evidence | Remaining qualification |
|---|---|---|
| WP05 loader | `realtime-plan-loader`: valid IR, invalid kinds/layouts/kernels/cycles, stable node diagnostics and large graph validation | M0 dependency and milestone acceptance remain open |
| WP06 control | `realtime-control`: operation references, fixed-quantum cadence, bounded catch-up and zero C++ allocations with a positive control | No live handoff or cross-host audio claim |
| WP07 audio | `realtime-audio-executor` and `realtime-dsp-c-abi`: kernel references, repeat bytes, smoothing/events, sink sanitation and zero C++ allocations with a positive control | C allocation/device-callback audit and browser audio qualification remain open |
| WP08 render | `realtime-render-schedule` and `realtime-offline-gpu`: retention, replacement resize, chain pixels, cache pressure and readback recovery | Driver allocation audit and supported live preparation remain open |
| WP09 offline driver and CLI | `realtime-offline-clock`, `realtime-offline-driver`, `realtime-offline-render-export` and `scripts/cli-check.mjs`: exact scheduling, independent samples/pixels, repeated artifacts and rejection controls | M0-before-M1 merge order and final acceptance remain open |
| WP10 browser decision | Pinned Wasm builds, native/browser fixture comparisons and guarded 64-pass comparisons pass. Q8 selects C++/Wasm | Production browser lifecycle and audio qualification belong to WP24/WP25 |

The [packed verification run](https://github.com/nodetool-ai/nodetool/actions/runs/43527502640)
passes every selected affected-test bucket and the fixed typecheck, lint, harness
gate and packaged-backend checks. The
[package matrix](https://github.com/nodetool-ai/nodetool/actions/runs/43527502777)
passes on Linux, macOS and Windows with both tested Node versions. The
[Docs CI run](https://github.com/nodetool-ai/nodetool/actions/runs/43527502638)
passes. These current CI results supersede pending CI qualifications recorded
below. Earlier failed local commands retain their failed exit status and do not
describe the current Linux CI result. The Windows instruction-alias, security
and symlink limitations remain local limitations.

The scoped gate permits implementation progress. It does not complete M0,
qualify a live device or close M1 and its work packages. Every missing
requirement remains in the [deferred ledger](#deferred-acceptance-work).
Hardware evidence, driver auditing, the unsupported live preparation APIs and
merge ordering are the remaining M1 acceptance dependencies. Later compiler,
synchronization, swap and editor work is not part of the M1 implementation scope.

## M0 hardware spike status

| Dependency | Status on macOS arm64 (Apple M4 Pro) |
|---|---|
| [WP01 #7392](https://github.com/nodetool-ai/nodetool/issues/7392) | Measured in [wp01-macos-arm64.json](../../docs/plans/graph-runner-realtime-bench/wp01-macos-arm64.json): Qt container + wgpu Metal `Fifo` surface proven (R1), `SubmitGate` vs ungated vs second device measured (R2), cold and warm pipeline creation timed |
| [WP02 #7393](https://github.com/nodetool-ai/nodetool/issues/7393) | Measured in [wp02-macos-arm64.json](../../docs/plans/graph-runner-realtime-bench/wp02-macos-arm64.json): macOS `THREAD_TIME_CONSTRAINT_POLICY` + CoreAudio `os_workgroup_join` granted (R9), all five 10-minute CoreAudio profiles at 0 underruns and 0 C++/C allocations, 48 kHz conversion measured (Q3), swap WAV recorded and analyzed (R11) |
| [WP03 #7394](https://github.com/nodetool-ai/nodetool/issues/7394) | Measured in [wp03-macos-arm64.json](../../docs/plans/graph-runner-realtime-bench/wp03-macos-arm64.json): Apple clang 21 native, Node Wasm, and Chrome 158 AudioWorklet byte-identical across 512 quanta (`sha256: 0df66eb1467ab839f933a0e861b5246cc15d443e3c43f85220ae3bf026d38ad6`), mean 7.17 µs / worst 110 µs |
| [WP04 #7395](https://github.com/nodetool-ai/nodetool/issues/7395) | Combined WP01+WP02 click/flash producer (`realtime-wp04-sync-spike`) built and verified on macOS ([wp04-macos-sync-telemetry.json](../../docs/plans/graph-runner-realtime-bench/wp04-macos-sync-telemetry.json)), R1/R2/Q3/section 13 budgets updated. Physical phone camera + microphone recording for D7h remains open |

R1 (macOS), R2, R9 (unsigned macOS), R11, and Q3 are answered from macOS M0
measurements. Q8 selects C++/Wasm from the WP10 native/browser comparison.
WP04 physical camera-and-microphone sync recording for D7h remains open before
full M0 qualification.

## M1 work packages

| Work package | State |
|---|---|
| [WP05 #7396](https://github.com/nodetool-ai/nodetool/issues/7396): schema and loader | Schema, loader and fixtures implemented. Current Linux Release, ASan/UBSan, TSan and Docs CI pass. Local instruction-alias verification remains blocked as described below |
| [WP06 #7397](https://github.com/nodetool-ai/nodetool/issues/7397): control executor | Register machine, project math and fixed-quantum state implemented. Windows Release/ASan and current Linux Release/ASan+UBSan/TSan pass. Current selected aggregate CI passes. See [operation contracts](control.md) |
| [WP07 #7398](https://github.com/nodetool-ai/nodetool/issues/7398): audio executor | C ABI, planar execution, linear/one-pole smoothing, events, built-in kernels and sink sanitation implemented. Windows Release/ASan and current Linux core/offline sanitizer checks pass. See [audio contracts](audio.md) and verification below |
| [WP08 #7399](https://github.com/nodetool-ai/nodetool/issues/7399): render executor | Scheduling and provisional private-device offline GPU backend implemented. Windows Release/ASan and Linux software-adapter references pass. Full-host Linux Release, ASan/UBSan and TSan pass with lavapipe. Driver allocation audit and live-device exit evidence remain pending. See [render contracts](render.md) |
| [WP09 #7400](https://github.com/nodetool-ai/nodetool/issues/7400): offline driver and CLI | PNG/WAV export, local PCM/texture slots, shared CLI parsing and registered offline harness implemented. Current standalone and full-host CLI fixtures pass in Release and sanitizers. Remaining acceptance dependencies are listed above |
| [WP10 #7401](https://github.com/nodetool-ai/nodetool/issues/7401): browser comparison and Q8 | Header inventory, C++/TypeScript Chrome frame comparisons, 64-pass timings and render-only candidate download sizes are recorded. A mid-range color regression verifies presentation conversion. Q8 selects C++/Wasm. Pinned toolchain CI passes at `b9cd13af71`, including both Wasm builds, fixture comparisons and benchmark guards. See [comparison results](spike/browser/README.md) |

## Earlier local verification

M0's local build, typecheck, lint, native tests and harness checks pass. The
earlier local aggregate affected test run stops at Windows browser-isolation tests.
Browser isolation and credential ACL work are deferred. Real file-symlink
tests await CI with symlink privileges. These are not passing results.

M1's package build, typecheck, lint, Windows Release and ASan native tests and
affected native tests pass. The core-only affected selection against
`codex/realtime-m0-spikes` passed before the Windows fixture changes expanded
that selection. The Linux loader CI results are recorded in
[the initial core run](https://github.com/nodetool-ai/nodetool/actions/runs/43292903682).
The core-only result does not replace aggregate verification.

The first two full M1 harness runs pass 20 of 21 selfchecks. One fails on a
five-second preset-preview timeout. The other fails on a five-second resource
copy timeout followed by cleanup racing the copy. Both integration suites now
have a 30-second Windows budget, and resource cleanup stays with its asynchronous
operation. Their assertions are unchanged. All eight focused tests pass. The
subsequent local full harness rerun passes those fixtures but fails the separate
`preset-previews` CLI dry-run test's five-second budget. All ten tests in that
suite pass in isolation. The full harness result remains failed.

The expanded affected run after those fixes passes both repaired fixtures but
fails the real-Turbo planning test's two-minute budget. Its isolated rerun passes
all seven tests. The affected run still exits with failure. The inherited
Windows security and symlink limitations remain unresolved.

The [control CI run](https://github.com/nodetool-ai/nodetool/actions/runs/43299450162)
passes Release, ASan/UBSan and TSan. Ordinary Windows control tests count zero
C++ allocations during ticks, with a positive control. A deliberately changed
one-step-per-frame implementation fails the cadence regression. Native/Wasm
byte parity has not been measured. Review also found unnecessary intermediate
evaluation of independent analytic operations. A regression fails before the
fix and verifies execution counts for pure-analytic and mixed programs afterward.

This Windows checkout materializes the tracked `.claude` symlink as a text
placeholder. Local `check:agents-docs` consequently fails that existing alias
check. The new instruction files have matching companions and are linked from
`native/AGENTS.md`; CI must verify the complete instruction graph.

## Audio verification

The WP07 implementation passes Windows Release and ASan CTest, including the C
ABI consumer. [Linux audio CI](https://github.com/nodetool-ai/nodetool/actions/runs/43309938791)
passes Release, ASan/UBSan and TSan. Reference tests cover every built-in kernel, including a fixed
noise sequence and node-identity seeding. Tests also cover planar routing,
buffer reuse, snapshots, linear and one-pole smoothing, event ordering, late
events, sink sanitation and byte-identical repeated runs. The ordinary build
counts zero C++ allocations over 4,096 quanta, with a positive control. This
does not audit C allocation functions or device callbacks.

Review found that biquads ignored sampled parameter curves with equal
endpoints. The direct ABI regression fails before the fix and passes afterward.
Silence-after-signal tests verify cleared filter/delay tails and report timings.
Their broad regression guard does not establish hardware deadlines.

Package build, typecheck, lint, `test:affected:native` and the audio-only
`test:affected -- --base f20f3f6376` selection pass. This scoped result does not
clear the broader Windows aggregate failures above. No hardware-dependent issue
is closed. WP12 device integration, WP13 synchronized parameter handoffs and
WP24 Wasm qualification remain separate work.

The audio-turn full harness run fails `repo-scripts`: its invocation omitted the
local `jq` directory from `PATH`, breaking CI-planning and deploy fixtures, and
the pack-contamination test exceeded its five-second budget. All five failed
cases pass in a focused rerun with local `jq` and Git's Unix tools on `PATH`.
That rerun does not turn the aggregate result into a pass.

## Render and offline integration

WP08 prepares graph scheduling, version/uniform invalidation, volatile texture
liveness, retained-cache storage and LRU eviction with live-input pinning.
The private-device backend prepares fragment/compute pipelines, binding variants,
textures and one aligned uniform buffer. Presentation performs explicit transfer
and alpha conversion. Three staging buffers provide ordered readback and
backpressure. Callback records outlive device teardown, which may wait and is
not a realtime operation.

The approved [offline M1 exception](../../docs/plans/graph-runner-realtime.md#provisional-offline-m1-exception-rt-f44)
allows synchronous pipeline preparation before activation on a private device.
Live/shared-device support remains blocked because the pinned wgpu-native release
lacks the compilation-info and asynchronous pipeline APIs required by design
section 9.2, rule 4. See the [source evidence](render.md#native-pipeline-api-limitation).
No external device or live-session attachment is accepted.

WP09 coordinates rational video timestamps, control ticks and 128-sample audio
quanta. It trims the final quantum, exports float WAV tracks and straight-alpha
PNGs, and publishes the completion manifest only after output streams close.
Scalar `audioControl` bindings provide synchronous endpoint snapshots and existing
smoothing. Audio `time.frame` counts quanta. Render `time.dt` uses video intervals.
This does not implement WP13 live handoffs.

Local `--slot ID=FILE` inputs supply immutable planar float32 PCM or raw textures.
Consumed inputs are required and bounded. Unknown, duplicate, malformed and
unused bindings are rejected. There is no media decoding, network resolution or
resampling. Control/event/latched slot inputs remain unsupported. See the
[offline contract](offline.md).

The standalone CLI and optional `NODETOOL_GRAPH_RUNNER_REALTIME=ON` host command
share their parser. Windows standalone arguments preserve Unicode paths.
The full graph-runner Release build and dispatch checks pass in Linux CI.
They have not been built or executed locally. The `realtime-offline` registry entry invokes the native build,
checks required CTest inventory, runs adapter-backed tests and exercises the CLI.
Its expensive classification keeps it outside the default cheap gate, so it was
run explicitly. A dedicated Linux lavapipe job runs the same script without skips.

## Verification of the offline integration

`node native/realtime/scripts/check.mjs` passes on Windows with MSVC Release and
the requested D3D12 software adapter. All nine required CTest entries pass,
including shader-chain pixels, compute upload/readback, ring backpressure,
PNG/WAV/manifest repeatability, audio-control cadence, slot ingestion and error
paths. The CLI checks pass for Unicode paths, PCM samples and EOF silence,
final trimming, existing-output preservation and invalid arguments/bindings.
The inventory audit is tested against empty and missing-test inputs.

The shader-chain regression initially produced incorrect per-pass uniform values
with static buffer ranges. Declaring block sizes fixed different-sized layouts
but failed a new same-sized, different-value case. Explicit dynamic offsets pass
both cases with the shared buffer and queued readbacks. The underlying backend
cause is not established. The regressions retain the original pixel references.

Package build, typecheck and lint pass. All 228 harness-registry tests pass.
The full default harness gate passes all 21 selected selfchecks. The earlier
`test:affected` invocation failed in repository-script integration tests:
mutation planning, packed CLI workflow checks/installation and local MCP startup
exceeded their process or test budgets. The later gate passes its script suite,
but does not change the earlier affected command's failed exit status.
The affected-native command against the M0 base passes all nine realtime tests
but exits with failure because the full graph-runner build is not configured on
this host. The corresponding Release integration subsequently passed in CI.

The same offline harness passes with Windows MSVC AddressSanitizer, including
all nine CTest entries and CLI checks. This instruments the C++ host code, not
the prebuilt wgpu-native library or graphics driver. The [Linux realtime run for `b911a367dc`](https://github.com/nodetool-ai/nodetool/actions/runs/43344491452)
passes core Release, ASan/UBSan and TSan, plus the separate lavapipe offline
export job. The core sanitizer jobs exclude the optional GPU backend.
The [full graph-runner Release job](https://github.com/nodetool-ai/nodetool/actions/runs/43344491439/job/131620414613)
passes build, CTest and realtime command-dispatch checks. Its ASan/UBSan job
fails LeakSanitizer in the two offline GPU tests, reporting 1,200 and 1,568 leaked
bytes. Stacks reach Vulkan adapter enumeration with unidentified library frames.
The cause is not established. With lavapipe explicitly selected, the
[standalone offline sanitizer job at `ff8dffdd6d`](https://github.com/nodetool-ai/nodetool/actions/runs/43352730471/job/131647522012)
passes ASan/UBSan with leak detection enabled. The same run passes offline
Release and all three core configurations. No leak suppression was added.
This qualifies that configuration, not the cause of the earlier leak. The
[full-host ASan/UBSan rerun at `d1656fead3`](https://github.com/nodetool-ai/nodetool/actions/runs/43357864437/job/131664189109)
also passes all 65 CTest entries and realtime CLI checks with lavapipe and
leak detection enabled. The same run's
[Release](https://github.com/nodetool-ai/nodetool/actions/runs/43357864437/job/131664188926)
and [TSan](https://github.com/nodetool-ai/nodetool/actions/runs/43357864437/job/131664188698)
jobs each pass all 65 tests and CLI checks. No new suppression was added.
Driver-internal allocation audits remain incomplete.
Earlier audio/control sanitizer evidence applies only to its recorded revision.
WP08 and WP09 remain open. Broader native/Wasm parity and
all M0 hardware measurements remain unfinished. No hardware-dependent issue
receives a closing reference.

## Q8 comparison verification

The C++ and TypeScript browser hosts pass both WP09 fixture comparisons and a
mid-range color regression. The prior TypeScript adapter fails that regression
without the presentation conversion. Three benchmark trials per candidate pass
pixel and catalog-inventory checks. The header and host-adaptation guards pass,
as do the workflow contract tests. Typecheck and lint pass for this batch.
The aggregate affected-test run fails a five-second pack-import ratchet test
timeout. Its isolated rerun passes all 12 tests, without changing the failed
aggregate result. The affected-native check against the pre-batch HEAD passes all seven selected
core tests. It does not exercise the optional GPU backend. The full harness run
passes all 21 selfchecks but exits nonzero because the browser scripts lack a
surface mapping. A regression reproduces that gap. The new manual browser
harness fixes the mapping, all 230 registry tests pass, and the gate dry run
reports no unmapped code or mapping violations. The affected package builds and
typechecks. The full gate is not rerun for this registry-only correction.

The [Linux realtime run at `d1656fead3`](https://github.com/nodetool-ai/nodetool/actions/runs/43357864455)
passes core Release, ASan/UBSan and TSan, and standalone offline Release and
ASan/UBSan with lavapipe and leak detection enabled. Its
[browser comparison step](https://github.com/nodetool-ai/nodetool/actions/runs/43357864455/job/131664095588)
verifies the pinned Emscripten SDK revision and Emdawn checksum, builds both
wasm32 hosts and passes all three fixture comparisons in Chromium
148.0.7778.96. The benchmark completes three trials per candidate with pixel
and catalog guards. These CI timings are diagnostic. They do not replace the
recorded Windows comparison or qualify hardware deadlines, callback lifecycle,
production asynchronous preparation or live/shared-device use.

The [packed verification run at `d1656fead3`](https://github.com/nodetool-ai/nodetool/actions/runs/43357864518)
passes fixed checks, packed installation, release pins and every verification
bucket except the game bucket. The game tests pass, but their post-test
diagnostic step exits 127:
the container's default `sh` cannot execute Bash's `shopt`. The dependent
`core-smoke` status also fails. Both Chromium diagnostic steps now explicitly
select Bash. A regression fails before that correction and passes afterward,
including execution of the diagnostic success path. All three focused
Chromium workflow tests pass. The
[game verification bucket at `a75ccb5de9`](https://github.com/nodetool-ai/nodetool/actions/runs/43365856600/job/131690884743)
also passes, including the corrected diagnostic step. The same revision's
[realtime CI](https://github.com/nodetool-ai/nodetool/actions/runs/43365856623)
passes core Release, ASan/UBSan and TSan, standalone offline Release/ASan+UBSan
and the wasm32 fixture/benchmark checks.

## GPU retention and replacement resize

The software-adapter fixture now reads back a retained red source combined with
alternating volatile output for 101 frames. A separate schedule instance verifies
one retained execution and four volatile executions per frame, with two reused
volatile textures. The GPU pixels preserve the retained channel while the
volatile channel changes. Corrupting a retained pixel fails the comparator.
Preparing the unchanged pass graph with an 8×8 session produces the resized
golden instead of reusing the old 4×4 resources. This is offline replacement
preparation, not live resizing or cross-plan cache migration.

Windows MSVC Release passes `realtime-render-schedule` and
`realtime-offline-gpu`. The affected-native command against `a75ccb5de9`, using
the GPU build and restricting CTest to those two tests, also passes. Windows
MSVC ASan passes `realtime-offline-gpu`. The GPU fixture requests a software
adapter. Sanitizers cover C++ host code, not the prebuilt GPU library or driver.
The [standalone Linux realtime run at `0c09a8c5dc`](https://github.com/nodetool-ai/nodetool/actions/runs/43368736566)
passes offline Release and ASan/UBSan with lavapipe, including this expanded
fixture, and core Release/ASan+UBSan/TSan and wasm32 checks. Full-host sanitizer
qualification subsequently passes at `b9cd13af71`, as linked in the current review.
Broad checks were not rerun for this fixture-only batch.

## Damper export cadence

The [damper fixture](tests/fixtures/offline-damper.json) adds actual WAV/PNG
export checks to the executor's cadence tests. Both 44.1 and 48 kHz runs cover
60, 120 and 2 video frames per second. The audio-only driver checks every PCM
sample against a closed-form quantum-endpoint reference within `2e-6`.
The GPU export checks every frame against the completed-quantum reference
within one byte per channel. Frames at common timestamps and complete WAV
tracks must be byte-identical across cadences. Repeated 60 Hz mixed exports
compare every file, including the manifest. Negative controls reject one
corrupted PCM sample and a frame reference stuck at time zero.

The fixtures and their executors, output files and private devices belong to
one offline test thread. They introduce no threads or shared-device attachment.
These checks do not implement WP13 synchronized parameter changes or establish
native/Wasm audio parity, physical timing or M0 hardware qualification.

Windows MSVC Release and ASan pass `realtime-offline-driver` and
`realtime-offline-render-export`. The affected-native command against
`0c09a8c5dc`, with CTest restricted to those two cases, passes. A separate
GPU-disabled Release build also passes the driver test. The
[standalone Linux realtime run at `a8b1958691`](https://github.com/nodetool-ai/nodetool/actions/runs/43370759316)
passes offline Release and ASan/UBSan with lavapipe, including the damper
fixture, and core Release/ASan+UBSan/TSan and wasm32 checks. Broad checks were
not rerun locally for this fixture-only batch.

## Cache pressure and readback recovery

Software-adapter GPU fixtures now check retained-cache eviction at the minimum
two-texture execution budget, with pixel references and a below-minimum rejection.
The readback fixture recycles every staging slot while older frames remain queued,
checks distinct colors and frame numbers after backpressure, and rejects a short
destination span without consuming its capture. Teardown coverage includes one
and three outstanding map requests. A separate schedule instance supplies the
eviction counts. These are not direct GPU execution or driver-allocation counts.

Windows MSVC Release passes `realtime-offline-gpu` and
`realtime-render-schedule` through the affected-native command against
`a8b1958691`, restricted to those two tests. Windows MSVC ASan passes
`realtime-offline-gpu`. The test thread owns the schedules, private devices,
staging storage and callback records until backend destruction. The
[standalone Linux realtime run at `270251bb0f`](https://github.com/nodetool-ai/nodetool/actions/runs/43371697041)
passes offline Release and ASan/UBSan with lavapipe, including these cases,
and core Release/ASan+UBSan/TSan and wasm32 checks. Broad checks were not
rerun locally for this fixture-only batch. Live/shared-device support remains blocked.

## Stateful browser comparison

The browser harness now includes the damper fixture. All three changing PNG
frames and the manifest match native bytes. Decoded browser pixels also match
the independent completed-quantum exponential reference within one byte per
channel. Corrupted decoded pixels fail that check. The TypeScript fixture
adapter rejects the unsupported control operations, while its original three
static comparisons still pass. WAV checks remain limited to header and length.

A fresh C++/Wasm candidate build with the pinned Emscripten SDK and the
four-fixture comparison pass on Windows Chrome 156.0.8078.80 with SwiftShader.
The [standalone Linux realtime run at `fa52867580`](https://github.com/nodetool-ai/nodetool/actions/runs/43373047730)
also passes the four-fixture browser comparison and benchmark guards, offline
Release/ASan+UBSan and core Release/ASan+UBSan/TSan. This does not qualify native/Wasm audio sample parity,
production asynchronous preparation, live/shared-device use or M0 hardware
measurements. Broad checks were not rerun for this browser-fixture-only batch.

## CLI fixture matrix

The CLI checker now exports control-only, audio-only, render-only, composed
mixed and damper plans twice through the executable's `live` command. It checks
exact output inventories, manifest counts, WAV format and samples, PNG pixels
and complete repeat bytes. Mixed audio must equal the audio-only track.
Negative controls reject empty artifacts, an incorrect damper frame and a
corrupted PCM sample. Unicode paths and existing argument/slot checks remain.

The expanded checker passes with Windows MSVC Release and ASan standalone
executables. Both existing CI entry points invoke it: the standalone offline
harness and the full graph-runner command-dispatch job. Linux standalone and
full-host Release/sanitizer qualification passes at `b9cd13af71`. Broad checks were
not rerun for this CLI-check-only batch.

## Required-check execution guard

The offline inventory audit now rejects disabled required tests, declared skip
return codes and nonempty skip expressions. A real CTest reproduction showed
that each policy can leave a required test unexecuted while CTest exits zero.
Both the per-entry regression and the subprocess reproduction fail before the
guard and pass afterward. Optional tests can still declare their own policies.

The complete offline check passes on Windows Release after this batch: all five
inventory regressions, all nine required native tests and the five-plan CLI
matrix pass. The real build's required entries contain no disabled/skip policies.
No C++ runtime code, threads or resource ownership changed. New-revision Linux
CI qualification of the guard passes at `fe1cebf0f5` in the
[standalone run](https://github.com/nodetool-ai/nodetool/actions/runs/43632411206).
The [full-host run](https://github.com/nodetool-ai/nodetool/actions/runs/43632411207)
also passes its native tests and CLI matrix at that revision.
Broad local checks remain
deferred under the targeted-check policy.

## Continuation after integration

Start subsequent milestone work from a fresh branch based on main after both
PRs have merged. The old M0 and M1 worktrees retain their original local heads.
Do not use those heads as the integration baseline. The conflict-resolution
worktree is separate from the main checkout and native-editor work.

The integration replays M0's commits over current main and M1's commits over
the updated M0. It preserves the newer native project/parity test mappings,
Windows editor build-directory behavior, graph-runner parity/editor checks
and affected-test filtering. Realtime dispatch and explicit software-adapter
selection remain in the combined workflow. Targeted selector/helper and
compiler checks pass locally. CI must qualify the rebased combined revision
before merge. No executor or compiler source changed during reconciliation.

Use the [implementation plan](../../docs/plans/graph-runner-realtime-issues.md#work-packages)
to select later work. WP16 remains partial. Its offline compiler work can
continue under the existing progress deferral. M2 starts with WP11's audio-I/O
extraction and then WP12's live session core. Device/surface qualification,
cross-thread synchronization and state transfer retain their dependencies.
Keep the acceptance ledger and every unfinished issue open after the PR merges.

## Compiler build inputs

The full integration quality run reproduced a Docker build failure: the
compiler's schema generator could not read
`native/realtime/schema/plan-v1.schema.json` in the build stage. The stage now
copies that canonical asset before building packages. A sparse build-input
reproduction fails without the schema and generates the exact bundled module
with the Dockerfile's declared copy.

The compiler's Turbo build task now hashes the canonical schema outside its
package. The input-inventory regression fails before the declaration and
passes afterward. A schema-only edit also changes the real Turbo build hash.
Targeted cache-input checks and scoped lint pass. Full Docker and combined
integration CI must pass at the corrected revision before merge. This changes
build inputs, not executor behavior or deferred milestone acceptance.

The corrected Docker build passes in the full quality run at `d2330ba843`.
That run also exposed drift in the generated anti-slop configuration: the new
compiler package was absent from its measured-clean rule sets. Canonical
regeneration adds those enforcement entries without removing existing coverage.
Scoped compiler enforcement passes. The final main-targeted gate must verify
the regenerated configuration before M1 merges.

## Native model schema reconciliation

The final main integration run at `062cc5b125` passes the aggregate quality
gate but fails `gr_context_tests` and `gr_models_tests` under ASan/UBSan.
Both report a missing `branch_id` column. The production message model had
advanced beyond the native guest repository's frozen baseline and compatibility
migrations. This is a SQL schema failure in the model/context fixtures.

The repository now adds the nullable `branch_id` and `branch_after` columns
inside its existing preparation transaction, following the production
`20261115_000000` migration. It preserves partially migrated columns and rows.
Targeted real-SQLite checks cover fresh and partial schemas, existing values
and repeated application. The native fixture also writes branch metadata and
checks it after reopening. Current main is reconciled into the isolated
integration branch. Full native and sanitizer CI must pass the correction
before M1 merges. Hardware deferrals and unfinished issues remain open.

## Private-device sanitizer tracking

The full-host run at `919973f295` passes Release, ASan/UBSan and the aggregate
quality gate. TSan passes the model/context correction and 64 other CTests,
but reports an invalid mutex unlock in Mesa Gallium during the two offline GPU
tests. Its allocation stack enters LLVM MCJIT. The inherited graph-host filter
ignores LLVM calls while Gallium calls remain visible, which may hide one side
of the mutex operations.

An unfiltered run at `9c85c72ef3` passes 66 CTests but exposes the prebuilt
lavapipe queue-mutex teardown report already documented in the inherited host
filter. It does not pass the GPU qualification. Release, ASan/UBSan and the
aggregate quality gate pass at that revision.

The private-device CTests and realtime CLI matrix now derive their filters
from the existing host file with only the LLVM exclusion removed. This adds
no library exclusion and retains the existing prebuilt-driver boundary while
restoring LLVM/Gallium mutex tracking. Error and deadlock reporting remain
enabled. TSan runs the two GPU checks before the long host suite so a driver
tracking regression fails early. Linux CI must verify the narrower inherited
configuration before merge. Unfiltered driver verification, driver allocation
and hardware qualification remain open.

A fresh CMake inventory verifies both GPU test environments. Comparing active
filter entries proves exactly the LLVM exclusion was removed and none added.
Both targeted Windows Release GPU CTests pass with the generated configuration.

The narrower filter attempt at `087c9a6202` still fails both GPU checks with
an LLVM/Vulkan lock-order report. It is not passing evidence. The private tests
and realtime CLI now use unfiltered TSan with Mesa's
[documented serial rendering mode](https://docs.mesa3d.org/envvars.html#envvar-LP_NUM_THREADS)
and on-disk shader caching disabled. This avoids relying on synchronization in
uninstrumented worker/cache queues. Release and ASan/UBSan retain ordinary
driver threading. TSan error and deadlock detection remain enabled. CI must
verify this bounded configuration before merge, and threaded driver verification
remains deferred.

## Provider-job fixture ordering

The Release integration run at `c4a82051ad` passes realtime and editor checks
but fails the existing provider-job fixture's immediate cancellation-count
assertion. One closed worker can free a slot before the other reports its
cancellation. The fixture now waits for both observations, with its wait mutex
released before the final report so no callback still needs that mutex when
the fixture returns. The cancellation assertion and capacity checks remain.
CI repeats the Release job-state suite before the full host suite. This fixes
test ordering and does not change provider-job behavior.

## Provisional progress gate

The user accepts [WP09's scoped M1 evidence](https://github.com/nodetool-ai/nodetool/issues/7400)
for implementation progress, plus WP10's Wasm build and Q8 decision. The
[design](../../docs/plans/graph-runner-realtime.md#152-provisional-m1-progress-gate)
and [plan](../../docs/plans/graph-runner-realtime-issues.md#provisional-progress-and-deferred-work)
now use that scope. Broader acceptance requirements remain tracked below.
Current-revision CI must supply its actual results before qualification is claimed.

## Deferred acceptance work

Every row remains open until its completion evidence passes. Independent work
can use the prepared offline contracts. These deferrals do not enable live or
shared-device operation, close issues or change PR merge ordering.

| Deferred requirement | Owning work | Evidence needed to finish |
|---|---|---|
| Complete graph-to-IR compiler and snapshots | [WP16 #7407](https://github.com/nodetool-ai/nodetool/issues/7407) | Required graph forms, including stateful controls shared across domains and batch rewrites, compile to loader-qualified snapshots with stable slots and state keys |
| Synchronized parameter changes | [WP13 #7404](https://github.com/nodetool-ai/nodetool/issues/7404) | A change reaches audio and picture at the required quantum/frame, including rapid revisions and clock-generation changes |
| Prepared-media publication and live slot lifecycle | [WP19 #7410](https://github.com/nodetool-ai/nodetool/issues/7410) | Decode/resample and publication validate the prepared rate/layout, frame count and content hash, with immutable slot replacement, retirement and per-run resource transfer |
| Stall and live-device timing | [WP12 #7403](https://github.com/nodetool-ai/nodetool/issues/7403), [WP15 #7406](https://github.com/nodetool-ai/nodetool/issues/7406) | Stall/load fixtures and measured device budgets pass on the required hardware |
| Swap-state continuity | [WP18 #7409](https://github.com/nodetool-ai/nodetool/issues/7409) | Unchanged audio paths preserve bytes, and changed paths satisfy the sink-ramp checks |
| Browser audio sample parity | [WP24 #7415](https://github.com/nodetool-ai/nodetool/issues/7415) | Each qualified kernel meets its required native/Wasm agreement level |
| Driver allocation audit and supported live preparation | [WP08 #7399](https://github.com/nodetool-ai/nodetool/issues/7399) | Allocation evidence covers the required driver paths, and the live backend supports the compilation/error APIs required by the design |
| Unfiltered threaded software-driver verification | [WP08 #7399](https://github.com/nodetool-ai/nodetool/issues/7399) | Driver-backed TSan passes with normal driver threading and no prebuilt-library exclusions, with the queue-mutex and LLVM/Vulkan reports resolved |
| M0 hardware evidence and R1/R2 | [M0 dependencies](#unverified-m0-dependencies) | Mac/device measurements, calibrated physical recording and decisions specified by WP01–WP04 |
| WP09 completion/merge before compiler integration qualification | [WP09 #7400](https://github.com/nodetool-ai/nodetool/issues/7400), [PR #7471](https://github.com/nodetool-ai/nodetool/pull/7471) | Required verification and merge ordering complete, then compiler fixtures are reconciled with the merged contracts |

## WP16 initial compiler slice

The [pure compiler package](../../packages/realtime-compiler/README.md) now
lowers one render sink, host-supplied shader/control descriptors, render-domain
state and explicitly typed batch texture boundaries. It bundles the canonical
schema asset. A stored snapshot covers a damper feeding a shader chain.
Compilation preserves graph identities and produces deterministic plans across
node/edge permutations. Boundary slots preserve full graph IDs.

Targeted compiler checks cover schema validation, diagnostics, stable identities,
input ownership and a large iterative traversal. The compiled fixture loads and
renders through Windows Release and ASan executables against independent pixel values.
Invalid register IR rejects before output. Registry coverage selects these checks
for compiler and canonical-schema changes. CI runs the compiler tests and native
fixture in the offline Release and sanitizer jobs. The
[standalone Linux run at `3543ef9dd4`](https://github.com/nodetool-ai/nodetool/actions/runs/43381172495)
passes the compiler tests and both native fixtures in Release and ASan/UBSan, alongside
the existing core Release, ASan/UBSan, TSan and Wasm/browser checks.
The [full graph-runner run at that revision](https://github.com/nodetool-ai/nodetool/actions/runs/43381172430)
also passes Release, ASan/UBSan and TSan. Packed-install, release-pin and selected
aggregate CI checks pass. The Windows Node 24 package-matrix runner lost contact
with GitHub during workspace setup. The
[subsequent package matrix at `54a6b15657`](https://github.com/nodetool-ai/nodetool/actions/runs/43501833748)
passes, including Windows Node 24. That resolves this runner-loss check without
a speculative source change.

The compiler tests and selected harness-registry tests pass. Package builds,
compiler typechecking, scoped lint, packed imports, browser bundling and the gate
dry run pass. Broad local checks were deferred under the targeted-check policy.

WP16 remains open. Mixed audio/render lowering, cross-domain control sharing, render
parameter slots and the full descriptor
expression vocabulary, delayed feedback, batch graph rewriting
and cross-domain stateful handoffs remain unimplemented. Product descriptors,
runner/editor integration and live-device behavior also remain outside this slice.
The dependency-order deferral above still applies while WP09 remains open. M1
and unfinished issues remain open.

## WP16 uniform expressions

Shader descriptors now accept data-only literal/property/operation trees for
uniform fields. Connected properties read control registers. Constant arithmetic,
comparisons, remap and vector packing fold. Project transcendental math and
tick-context sources stay in runtime IR. Nonfinite arithmetic results also stay
at runtime rather than becoming invalid JSON literals. Expression traversal is
iterative, detects cycles and enforces a size limit.

A second stored snapshot combines folded constants with a changing damper input.
Its native PNG checks use an independent scaled exponential reference. The
compiler tests cover executor arithmetic semantics, live property overrides,
vector widths, invalid trees, input-order invariance and deep shared trees.
Both compiler/native fixtures pass on Windows Release and ASan. Compiler tests,
package build/typechecking and scoped lint pass. Broad local checks remain
deferred under the targeted-check policy. Linux Release and ASan/UBSan CI also
pass the expression fixture at `3543ef9dd4`, as linked above.
The full descriptor expression vocabulary and the remaining WP16 requirements
above stay open. This adds no product descriptors or live-device integration.

## WP16 straight-alpha ingress

The compiler now inserts the catalog's straight-to-premultiplied RGBA8 pass
before consumers that require it. Conversions are shared by source, preserve
color-space tags and dimensions, and retain stable identities across revisions.
The batch slot keeps its original straight-alpha contract. Reverse and
floating-point conversion followed in the sections below.

A stored snapshot and native fixture cover fractional and zero-alpha pixels.
The native checker compares decoded PNG pixels with an independent quantized
premultiply/invert reference. Removing the conversion must make the loader reject
the plan before creating output. The
[standalone Linux run at `54a6b15657`](https://github.com/nodetool-ai/nodetool/actions/runs/43501833824)
passes the alpha fixture, core sanitizers and Wasm/browser checks. The compiler
tests, native Release/ASan fixture checks, package
build/typechecking, scoped lint and browser bundling pass locally. Broad local
checks remain deferred under the targeted-check policy. WP16 and the deferred
acceptance ledger remain open.

## WP16 audio DAGs and stable identities

The compiler now lowers audio-only DAGs for supported ABI 1 built-in kernels.
It orders nodes, assigns physical buffers by last use, and never aliases a
node's input/output without an in-place kernel contract. A fan-out fixture and
a large-chain check cover retention of shared inputs and bounded buffer reuse.
Delay size is structural data. Feedback cycles still reject.

Audio property parameters get audio sync, declared smoothing and stable slots.
The caller returns the detached allocation ledger on subsequent compiles.
Removed identities remain reserved until the session ends. State keys follow
the design's audio/control identity fields. Audio sink hashes cover logical
upstream content, independent of physical buffer and slot allocation. Initial
parameter values and smoothing are included because this slice embeds those
values at compile time. These metadata do not implement WP13 parameter transport
or WP18 state transfer and sink ramps.

The native checker exports gain-chain, fan-out and delay graphs at both session
rates and layouts against an independent quadrature reference. It also checks
the supported kernel ABI shapes, deterministic noise repeats and rejection of
overlapping live buffers. Corrupted PCM fails the reference check. Remaining
compiler scope is listed above. The
[standalone Linux run at `a5f8e529b8`](https://github.com/nodetool-ai/nodetool/actions/runs/43507918542)
passes the audio fixtures in Release and ASan/UBSan, plus core sanitizers and
Wasm/browser checks. The
[full graph-runner run at that revision](https://github.com/nodetool-ai/nodetool/actions/runs/43507917916)
also passes Release, ASan/UBSan and TSan.
Unfinished issues stay open.

Targeted compiler and SHA-256 tests, package build/typechecking and scoped lint
pass. The expanded native checker passes on Windows Release and ASan. A normal
packed install outside the workspace imports the compiler and portable hash
subpath and compiles an audio graph. Render/audio results also match through an
isolated browser bundle with no Node globals or external imports. Broad local
checks remain deferred under the targeted-check policy.

## WP16 audio control bindings

Connected scalar control producers now lower into the audio domain and bind
DSP parameters through `audioControl`. A shared producer appears once. Stored
parameter values remain the initial smoothing endpoints. Audio and render use
one control lowering implementation. Control state keys remain independent of
the domain, while logical path hashes include the domain's control dependencies
and context-reading operations. Register allocation does not enter those hashes.

A stored snapshot covers a damper feeding gain. The native checker also loads
both checked-in audio snapshots directly through the loader and WAV exporter.
Targeted compiler checks cover
shared producers, stable slots/state keys, control hashes under different valid
register orders, dimension-dependent hashes, full graph identities, invalid
widths/versions/ports, cycles and a large iterative control chain. The native
fixture matrix compares clock, damper, ramp, one-pole and shared-control WAVs
against independent quantum references at both session rates and layouts. WAV
bytes must agree at 2, 60 and 120 fps. Wrong-domain and vector bindings reject
before output, and corrupted PCM fails the reference check.

Mixed-domain placement, signal history, WP13 synchronization and WP18 state
transfer remain deferred. The bindings use the offline host. Live parameter
transport stays in WP13. WP16 and unfinished issues remain open. The
[standalone Linux run at `e53bd0514e`](https://github.com/nodetool-ai/nodetool/actions/runs/43517660665)
passes the control matrix, core sanitizers and Wasm/browser checks. The
[full graph-runner run at that revision](https://github.com/nodetool-ai/nodetool/actions/runs/43517660722)
also passes Release, ASan/UBSan and TSan.

Targeted compiler checks, package build/typechecking and scoped lint pass.
The expanded control fixture matrix passes with Windows Release and ASan.
Normal-script packed imports compile an audio control binding outside the
workspace. Render/audio/control results also agree through an isolated browser
bundle without Node globals or external imports. Broad local checks remain
deferred under the targeted-check policy.

## WP16 prepared PCM and multiple audio sinks

Sample-player descriptors now lower prepared PCM boundaries into buffer slots.
Contracts require the session rate/layout, positive frame count and a full
SHA-256 hash of the prepared planar float32 bytes. Slots preserve full source
identities and are shared across players. Player state keys include slot,
length and content identity. The metadata remains trusted host input. Publishing
hosts must verify it against the bytes they publish. Decode/resample, publication
verification, live replacement and batch graph rewriting remain deferred.

One audio plan can now have multiple device/tap/record sink descriptions. Roots
are sorted by graph identity, shared producers appear once, and every sink's
producer buffer stays live through the quantum. Per-sink hashes remain equal for
an unchanged branch when an independent branch changes execution order, physical
buffers or parameter allocation. This supplies offline output streams and does
not enable live device routing or shared-device use.

Stored single/multi-sink plans load through the native loader and WAV exporter.
The fixture matrix checks distinct planar channel patterns, short clips and
quantum-crossing clips, exact finite tails, all declared streams and unchanged
WAV bytes at 2, 60 and 120 fps, at both session rates/layouts. Missing slots,
partial PCM and nonfinite input reject before output. Corrupted exported PCM
fails the reference check. A reproduced cached-edge validation bug is covered
by a regression: each PCM edge is validated before reusing its prepared slot.

WP16 and the acceptance ledger remain open. The standalone Linux Release and
ASan/UBSan jobs at `b9cd13af71` pass this PCM and multi-sink batch, as linked above.

Targeted compiler tests, package build/typechecking and scoped lint pass. The
expanded native fixture checker passes on Windows Release and ASan. A normal
packed install lowers prepared PCM and shared sink outputs outside the workspace.
Render/audio/control/PCM results agree through an isolated browser bundle without
Node globals or external imports. Broad local checks remain deferred under the
targeted-check policy.

## WP16 mixed-domain placement

A plan can now combine one render output with audio outputs. The compiler lowers
the render region and the audio regions separately and merges them. Following
RT-F47, an analytic control read by both regions appears once per domain with the
same graph identity. Registers are scoped per domain, as the loader requires.
A stateful control runs in the one domain that reads it. One read by both domains,
directly or through analytic controls, rejects with `stateful_domain` until the
signal history of WP22 exists. Audio signals cannot feed the render region, and a
batch output used as both a texture and a PCM boundary rejects.

Unit tests check the stored [mixed snapshot](../../packages/realtime-compiler/tests/fixtures/mixed-plan.json)
against the schema and compare each region with its single-domain compilation.
They cover node, edge and output permutations, time and constant controls in both
domains, stateful placement, the three rejections and render-only edits that
leave the audio plan, parameter slots, state keys and sink hash unchanged.

The stored snapshot loads through the native loader, and both control domains and
the audio executor prepare from it, with a core Release build on Linux. Moving the
audio copy of the shared control to the render domain rejects with `level/register`.
The core build cannot export pictures. The native fixture checker now exports the
mixed plans with the GPU build and requires WAV bytes equal to the audio-only plan
and PNG bytes equal to the render-only plan. That check runs in CI only, because
this host cannot fetch the GPU dependencies.

WP16 remains open. Shared stateful controls, batch graph rewriting, delayed
feedback and the full expression vocabulary remain unimplemented.

## WP16 render parameter slots

An unconnected property uniform of a shader now compiles to a plan param with
`immediate` sync, `none` smoothing and a new `renderConstant` field that names the
render-domain constant register holding its initial value. Connected uniforms and
expression property leaves get no param. Render and audio regions of a mixed plan
draw slots from one session ledger, audio first.

The loader rejects a render param whose register is missing, shared with another
param, produced by a non-constant op or of a different width (`register`,
`parameter`), one with `audio` sync (`param_sync`), one with smoothing
(`smoothing`) and one that also names `audioControl` (`parameter`). Each check
fails `realtime-plan-test` when removed. Compiler tests cover slot stability
across value edits, node order, an inserted pass, removal and reintroduction, and
the shared ledger. Removing the shared ledger, the connected or expression checks,
or the ledger input each fails them. The render, expression and mixed snapshots
and two plans with render params load through the core Release loader, and both
control domains and the audio executor prepare from them.

The render executor does not yet write param table values into the register.
That wiring belongs to the runner integration (WP19).

## WP16 control property params and sync policies

Every unconnected property that lowers to a constant register is now a param:
constant control values and the inputs of analytic and stateful controls, in
addition to shader uniforms. `audioConstant` joins `renderConstant` (renamed from
`renderControl`, which no executor read yet). A property read only by the render
region is `immediate`, only by audio is `audio`, and by both is one `synced` param
with a register in each domain, as design section 11.1 assigns. The shared
`level` control of the mixed snapshot is the stored example.

The loader rejects a param whose sync policy does not match the domains it names
(`param_sync`), a missing, shared, non-constant or differently sized register in
either domain (`register`, `parameter`), smoothing, and a combination with
`audioControl`. Removing each of the five policy, smoothing and exclusion checks
fails `realtime-plan-test`. Compiler tests cover the synced, audio-only and
render-only policies, slot stability when a control moves between domains, the
inputs of a stateful control, connected inputs and vector values. Dropping the
synced merge, the audio-domain params, the constant-control params or the input
params fails 3 to 12 tests each. Every stored snapshot that loaded before still
loads through the core Release loader and prepares both control domains.

The executors do not yet write param table values into either register (WP19).

## WP16 premultiplied-to-straight conversion

A consumer whose texture input requires straight alpha, such as chroma key or
denoise, now receives an explicit `alpha.premulToStraight@1` pass from a
premultiplied RGBA8 source. Consumers of one source share it, and it follows the
source's retention and size. The conversion's output is the only straight pass
output. The loader now checks a pass output's alpha against its module's
declared output (`ModuleDefinition::outputAlpha`, read from the catalog) instead
of requiring premultiplied everywhere, and rejects a presented straight pass.
The offline GPU host records each pass's alpha and checks catalog outputs and
inputs against it.

Loader tests accept a premultiplied, straight, premultiplied chain and reject a
conversion with a premultiplied output, an ordinary module with a straight
output, a premultiplied source on a straight input, and a presented straight
pass. Removing the module-output or present check fails `realtime-plan-test`.
Compiler tests and the stored [reverse snapshot](../../packages/realtime-compiler/tests/fixtures/render-reverse-alpha-plan.json)
cover insertion, sharing beside a premultiplied input of the same source,
volatile retention, and a straight batch source that needs no conversion. The snapshot loads through the core Release loader.
`offline_gpu_test` gains a round trip through both conversion modules that must
return the source bytes, and a premultiplied slot feeding a straight input must
fail preparation.

## WP16 floating-point alpha conversion

Alpha conversion now keeps an `rgba16float` source's format in both directions.
The GPU catalog exports a `working` entry for each compute module with working
output precision: the WGSL and bind-group layout specialized by
`resolveWorkingModule` to `rgba16float` storage. Fragment modules need no entry,
because the render attachment carries the format. The offline GPU host runs the
`working` entry for a compute pass with an `rgba16float` output and fails
preparation at the pass's node when the entry is missing. The loader reads the
same fact into `ModuleDefinition::floatOutput` and rejects an `rgba16float`
pass on a module without float output with reason `format`.

Compiler tests cover float conversion in both directions. A loader test rejects
a float pass on a module without float output. `offline_gpu_test` converts a
half-float slot to straight alpha in float storage and back to premultiplied
RGBA8, compares the pixels, and rejects the plan against a catalog without the
`working` entry. Both offline GPU tests pass locally on lavapipe.

## WP11 audio-io extraction

[native/audio-io](../audio-io/README.md) now holds the miniaudio playback device
and null backend, `AudioClockFeed`, `OutputLatency`, `PcmRing` and the test
allocation counter. It depends on the standard library and miniaudio only. The
new `PlaybackDevice` owns the miniaudio context and device, which replaces the
timeline engine's hand-released pair and its `native-rules #6` marker. Following
RT-F36 and design section 11.4, `RealtimeSeqLockReader` gives realtime code a
bounded `tryLoad` with a fixed attempt count and a failed-read counter, and no
blocking `load`. The realtime tests and spikes link the library instead of
reaching into `native/timeline-player`.

`audio-io-test` passes with GCC Release, ASan/UBSan and TSan, and with Clang
ASan/UBSan and TSan, on Linux. A reader whose `tryLoad` calls the blocking
`load` fails the held-writer check and hangs until its timeout. The realtime
core presets pass their seven tests with GCC and Clang in all three
configurations, and the spike build passes all fifteen CTest entries in Release.
The changed `AudioEngine.cpp` compiles with GCC and Clang against Qt 6.4
headers. This host has no Qt 6.12, so the timeline and timeline-player suites
were not built or run locally. Their CI must show the timeline's existing audio
tests pass unchanged before WP11's exit evidence is complete. WP11 remains open
until then, and the M0 dependency remains as recorded above.

## WP12 live session core

[`LiveSession`](include/nodetool/realtime/live_session.h) runs the prepare
thread, the audio render thread with the buffered driver, and the playback
device of [native/audio-io](../audio-io/README.md). Plans and slot values cross
through the single-slot handoffs and per-domain retire queues of
[live.h](include/nodetool/realtime/live.h). A slot value has one reference per
domain that reads it. The destructor stops the device, joins the audio render
thread, then the prepare thread, which destroys every plan. Stats come from two
seqlocks, one written by the audio render thread and one by the device callback,
plus prepare-thread counters.

`realtime-live` passes with GCC Release, ASan/UBSan and TSan, and with Clang
TSan. It checks:

- 20,000 plan and slot swaps against a spinning realtime thread. The retire
  queue carries many times its capacity, no take is deferred, and only the
  prepare thread destroys objects.
- A slot value shared by two consumer threads never has more than two
  references, and the prepare thread drops the last one.
- A session on the null device: 400 plan swaps, a malformed plan and a
  sample-rate mismatch rejected while the active plan keeps running, a device
  change that flushes the ring and raises the lead after the underrun, and zero
  C++ allocations on the audio render thread, with a positive control on that
  thread.

Inverted checks: an allocation added to the audio loop fails the allocation
check, and publishing without draining fails the swap test. With the section
11.4 capacity of `maxSlots + 2`, the swap test deferred takes in nine of ten
runs, because a take that runs before a drain can push after it. The queue now
holds `maxSlots + 3`, and the design section says why.

Not covered: the render thread (WP14), state follow on swap (WP18), tap and
capture rings, live
slot replacement inside the executors (WP19), and the macOS device workgroup.
The Linux `SCHED_FIFO` request is exercised. The macOS time-constraint and
Windows MMCSS paths are not compiled by Linux CI. Device-timing qualification
needs the hardware of WP02 and WP15.

## WP13 params and synced changes

[params.h](include/nodetool/realtime/params.h) adds the param table, the three
sync policies, the audio-applied table, the render-side apply rule of D7g, the
event queue, and plan staging in the render domain of
[live.h](include/nodetool/realtime/live.h). The live session reads params at
each quantum start, records synced changes and plan revisions, and passes
events to the audio executor.

`realtime-params` and `realtime-live` pass with GCC Release, ASan/UBSan and
TSan, and with Clang TSan. They check:

- The synced change of section 15 against a simulated 48 kHz audio clock with a
  lead of 8 quanta and a 60 Hz display: the sound takes the change at the next
  quantum start, and the picture takes it in the first frame whose audible time
  reaches that quantum, not one frame earlier or later. An immediate param
  written at the same time shows in the next frame.
- Rapid revisions within one ring lead: two synced revisions each reach the
  picture in the frame where their sound is audible. With three, the oldest
  shows at its sound, the middle one is replaced, and the newest wins at its
  sound. A render-only revision swaps at the next frame.
- The fallbacks: a clock generation change or a stopped device applies a synced
  value or the newest staged plan at once, and a lost record of a staged plan
  after a newer audio revision swaps to the newest.
- 5,000 synced revisions through threads for the prepare, audio and render
  roles: no deferred take, and only the prepare thread destroys plans.
- On the null device: plan values enter the table, a host write reaches the
  audio-applied table at a quantum start, a plan with an equal value keeps the
  host revision, a slot outside the table is rejected, and an event with an
  unknown node is dropped while quanta continue.

Inverted checks: a `syncedDue` that always returns true fails the synced change
test, and a staged swap that ignores audibility fails the rapid revision test.

The render staging needs two more retire entries per domain than section 11.4
counts, since a staged plan can retire without a take. A staged domain holds
`maxSlots + 5`. The section 15 check here is offline. The render thread, visual
clock and presentation latency are WP14, so the audible frame of a real frame is
not yet measured.

## WP14 visual clock and submit gate (part 1)

[`VisualClock`](include/nodetool/realtime/visual_clock.h) and
[`SubmitGate`](include/nodetool/realtime/submit_gate.h) are the headless parts
of WP14. `realtime-render-loop` passes with GCC Release, ASan/UBSan and TSan,
and with Clang TSan. It checks:

- Ten minutes of frames on a 59.94 Hz display reported as 60 Hz, with 0.3 ms
  acquire jitter, an audio clock 100 ppm fast and 1.5 ms jitter in the
  predicted audio position. After 600 frames the clock stays within 1 ms of
  the true audio position at each presentation, never steps, and its frame
  steps vary by less than a tenth of the prediction's. The measured period
  converges to within 0.05% of the display's.
- A frame that misses two refreshes advances three periods and counts two
  misses. A device change without a re-anchor steps once and counts it, and
  with a re-anchor sets the clock to the prediction. The first frame after an
  idle skip anchors without counting misses. A non-finite or backward
  observation leaves the clock unchanged.
- The gate, deterministic: with a device slower than one frame, no two batch
  units sit between frames, and no unit is submitted before the one before it
  is done. Under threads: four batch threads queue 2,000 units, no two are
  ever in flight, no frame has more than one unit before it, and in
  unsanitized builds the render thread allocates nothing for a unit.
- The render thread never destroys a unit, including one whose `batchDone`
  runs inside its own submit. Finished units wait in a preallocated ring
  until a batch or poll thread collects them.

Inverted checks: a gate that ignores the in-flight unit, a clock without error
correction, and an estimator that keeps the mode period each fail the test.

Not covered: the surface presenter and its adapter check, the change that
routes the graph runner GPU host's batch uploads through the gate, device
polling on the prepare thread, resize, surface loss, adaptive render scale and
device-lost handling. The WP01 spike has no committed measurements to compare
the gate against, so that exit check is open. Frame timing on a real display
is not measured.

## WP18 state across plan swaps

`AudioStateStore` and `AudioStateBlock` in
[audio.h](include/nodetool/realtime/audio.h) link a node's DSP state into the
next plan when its state key is equal. `SinkContinuity` in
[continuity.h](include/nodetool/realtime/continuity.h) runs the sink offset
ramp of section 11.3 when a swap changed the sink's `subgraphHash`. The store
belongs to the prepare thread and the continuity table to the audio render
thread. A block is destroyed on the prepare thread, with the last plan or the
store entry that names it.

`realtime-swap-state` and `realtime-live` pass with GCC Release, ASan/UBSan and
TSan. They check:

- The swap state test of section 15. An edit off the audio path (a new
  oscillator into a tap) gives the same output bytes as a run without the
  edit. An edit on the path (a gain after the delay, with a new
  `subgraphHash`) starts from the slope-predicted sample, no sample-to-sample
  change exceeds the wave's slope plus the ramp's decay, and the output equals
  the new plan's own output after 256 frames.
- A changed structural param or graph node starts from cleared state, and the
  block of a removed node is collected.
- An event after a swap applies at its stream frame.
- On the null device, under 400 swaps faster than the audio thread takes them:
  the oscillator's state follows every swap, the store holds one block, no ramp
  runs for an unchanged `subgraphHash`, one ramp runs for a changed one, and a
  plan with 17 device sinks is rejected.

Inverted checks: always creating a block, ramping on every swap, predicting
from the last sample only, ignoring `continueAt`, skipping collection and
ending the ramp after one quantum each fail `realtime-swap-state`.

Not covered: the hand-over of stateful control operations between the render
and audio domains, and the follow rule for retained render outputs and
feedback pairs. The live session has no render thread yet (WP14), so neither
has a running plan to follow. The audio control executor still starts each
plan with fresh state.

## WP15 live bench and stall test

`live bench` (see the [README](README.md#live-bench-and-the-stall-test)) runs
the idle, busy, stall and swap profiles and checks the section 13 audio budget
in [budgets/live-null.json](budgets/live-null.json). The live session records
the render time of each quantum on the audio render thread (a fixed 10 µs
histogram, no allocation) and the minimum ring fill in the device callback.

`realtime-live-stall`, `realtime-live-bench-swap` and
`realtime-live-bench-budget-check` pass with GCC Release, ASan/UBSan and TSan on
the null device. With a 4 ms sleep added to each quantum, the stall run misses
the budget with 261 underruns and a minimum ring fill of 0 frames. A 2 s stall
run misses because no stall ran.

Not covered: the GPU profile and the frame statistics, which need the render
thread and the surface presenter (WP14), and the 10 minute runs on the
reference machine with a real device, whose results section 13 requires.

