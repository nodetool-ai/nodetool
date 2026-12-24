# Realtime compiler

Pure WP16 preparation against the [canonical plan schema](../../native/realtime/schema/README.md).
The compiler handles one render sink, one or more audio sinks, or both in one plan. Render graphs support
registered shader/control descriptors, property/expression uniforms, render-domain
state and explicit batch texture boundaries. Audio graphs support built-in DSP
DAGs with property/control parameters. Results contain plan data, boundary reports,
parameter allocation and state keys, or graph-node diagnostics, without I/O.

Package builds read the canonical schema from `native/realtime/schema` and
generate the bundled schema module. Docker's build stage copies that source
asset explicitly. The compiler's Turbo build inputs include it, so schema
changes invalidate the build cache without changing the generated file by hand.

```ts
import { compileRealtimeGraph } from "@nodetool-ai/realtime-compiler";
const result = compileRealtimeGraph({ graph, descriptors, outputs: [outputId], session, revision });
```

Descriptors are host-supplied contracts, not graph properties. Boundary textures
require explicit output contracts. Plans preserve graph identities and use stable
escaped slot names. A color-space mismatch warns. A straight source receives
an explicit `alpha.straightToPremul@1` pass when a consumer requires premultiplied
alpha. A premultiplied source receives `alpha.premulToStraight@1` when a
consumer requires straight alpha, as chroma key and denoise do. Consumers of the
same source share the conversion. Format, dimensions, color-space tags and
retention follow the source, so an `rgba16float` source converts in
`rgba16float`.
Cycles and workflow execution-control edges
reject. Node and edge input order does not change the compiled plan.

Shader uniforms accept a property binding or `{ field, expression }`. Expression
leaves are `{ kind: "literal", value }` or `{ kind: "property", property, default }`.
Operations are `{ kind: "operation", op, inputs }` using the supported analytic
operation names. A connected property reads its control register instead of its
stored value. Repeated property references share the same graph input port.
Expressions contain data and never execute JavaScript supplied by the graph.

Constant arithmetic, comparisons, remap and vector packing fold at compile time.
Division by zero and zero-range remap follow the [executor contracts](../../native/realtime/control.md#operation-contracts).
`pow` and `tanh` remain runtime instructions to preserve the project's math.
Time and output-dimension sources also stay in the plan. Nonfinite fold results
remain runtime operations. Cyclic expressions, wrong arity, incompatible vector
widths and expressions beyond the compiler's size limit reject.

Audio descriptors specify an ABI 1 kernel, ordered input ports and parameters,
one output, a state version and an optional channel restriction. The compiler
validates the supported [built-in contracts](../../native/realtime/audio.md#built-in-kernels).
Each port uses the session layout. Each DSP parameter accepts either a direct
property binding (`{ property, default, smoothing? }`) or a scalar expression
binding (`{ field, expression, smoothing?, initial? }`, design section 6.1).
Constant expressions fold at compile time into finite float32 scalars with
`none`, `ramp` or `onePole` smoothing and audio sync; expressions with runtime
operations (`pow`, `tanh`, time/dimension sources) or connected scalar control
properties lower into the audio control domain, evaluate their initial smoothing
endpoint from stored property/default inputs at stream start (or explicit
`initial` override), and bind `audioControl`. Delay size is a
compile-time property. The delay kernel does not authorize graph feedback.
Pass ordering and buffer liveness are computed iteratively. Inputs remain live
through their last consumer, and outputs never overwrite inputs in the same node.

A DSP parameter's property port can connect to a live scalar control producer.
The compiler lowers that control region into the audio domain and emits an
`audioControl` register binding. Shared producers get one operation. The stored
parameter value supplies the initial smoothing endpoint. Offline execution samples
controls at quantum endpoints, independent of render frame rate, then applies the
declared smoothing. Vector producers and connected structural fields reject.
Runtime targets follow the native host's [scalar checks](../../native/realtime/audio.md#parameters-events-and-slots).
Audio and render lowering use the same control compiler. Sharing a stateful
producer between both domains still requires the deferred signal-history and
handoff work.

Each unconnected property that lowers to a constant register is a plan param:
a shader's direct uniform, a constant control's value, and an input of an
analytic or stateful control. The param names that register in `renderConstant`
or `audioConstant` and has no smoothing. Following design section 11.1, a
property read only by the render region is `immediate`, one read only by audio is
`audio`, and one read by both, such as a shared analytic control, is one `synced`
param with a register in each domain. Expression property leaves still fold at
compile time, so editing one needs a new revision. A connected input reads its
control register and gets no param. Audio and render regions of one plan share
the ledger. Audio allocates first, so render edits never move audio slots.

Pass the successful result's `allocation` back on the next call to preserve
parameter slots. This detached session ledger reserves removed `(node, field)`
identities, so removing/reintroducing a node cannot reuse another parameter's
slot. Discard the ledger when its session ends. The ledger is bounded, and
exhaustion rejects the candidate. It is not a cross-thread parameter table.

`stateKeys` contains SHA-256 identities for audio nodes and stateful controls,
using the design's graph identity, operation/version and session fields. Audio
keys also include structural delay size and channel layout. Nonstructural
parameter edits preserve those keys. Audio sink hashes include the logical
upstream edges, state keys, seed, initial parameter values, smoothing and control
dependencies. They exclude physical buffer IDs, parameter slot IDs and control
register numbers. Display dimensions enter a hash when a control reads them.
These are compiler metadata. State transfer and sink-ramp behavior remain WP18.

The `sample-player` descriptor declares `bufferInput`, an additional port for a
batch PCM value. Its ABI audio `inputs` array stays empty. Connect that port to
a node without a live descriptor and supply `batchPcm` metadata for the source
node/output: session `sampleRate` and `channels`, a positive integer `frames`
count below 2^32, and the full lowercase SHA-256 `contentHash` of prepared planar
float32 little-endian bytes. The compiler creates a stable buffer slot and reports
the boundary. Shared sources get one slot. Sample-player state keys include the
slot identity, frame count and content hash. Gain edits preserve those keys.
Direct batch-to-DSP audio ports remain unsupported.

PCM metadata is trusted host input for compile-time identity. The publishing host
must check it against the prepared bytes. The standalone CLI validates PCM shape
and finiteness. Decode/resample, contract verification during publication and live
slot replacement remain with the preparation/runner integration work.

Audio output IDs are unique and sorted in the resulting sink list. Shared DSP and
control producers execute once. Every sink producer remains live through the
quantum, including a source that also feeds downstream effects. Each sink hash
covers its own upstream path, so an independent branch can change without changing
that identity. This qualifies offline sink streams. Live device routing remains
deferred.

Build and test with `npm run build --workspace=packages/realtime-compiler` and
`npm run test --workspace=packages/realtime-compiler`. Both prepare the schema
asset from its canonical native source. The generated module is bundled for
browser/QuickJS hosts and ships in the package, with no runtime filesystem import.
Node callers can import `@nodetool-ai/realtime-compiler/native` for
`realtimeBinary`, `runRealtimeOffline`, `checkRealtimePlan`, and
`runRealtimeBench` without affecting the browser-safe root or `./browser-audio`
entry points.
Run `npm run test:native --workspace=packages/realtime-compiler -- [<executable>]`
for snapshot-to-native-loader/render and WAV checks (resolving `<executable>`,
`NODETOOL_REALTIME_PATH`, or `@nodetool-ai/daemon-<target>` via `realtimeBinary()`;
pass `--audio-only` for non-GPU builds).

A plan with one render output and audio outputs compiles each region on its own and
merges the results. Following RT-F47, an analytic control that both regions read is
placed in both domains, as one instruction per domain with the same graph identity.
A stateful control runs in the one domain that reads it. When both domains read it,
directly or through analytic controls, the compiler rejects it with `stateful_domain`,
because the audio thread must publish it through the signal history of WP22. Audio
signals cannot feed the render region. A batch output used as both a texture and PCM
boundary rejects with `identity_collision`. The audio region keeps its plan, parameter
slots, state keys and sink hashes when only the render region changes.

A successful result also returns rewritten `batchRegions` and a `report`:

- `batchRegions` partitions the batch subgraph upstream of every boundary slot into
  connected regions in `O((V + E) log(V + E))` time (without quadratic per-boundary
  ancestor rescans), appending one `SLOT_WRITE_NODE_TYPE`
  (`nodetool.realtime.SlotWrite`) node per boundary output with its slot metadata and
  collision-checked incoming `value` edge (design section 5.5). Each region carries
  deterministic `inputHash` and per-slot `slotHashes` over semantic node/edge inputs
  (matching the finite kernel's normalized edge kind, preserving deep, `__proto__`,
  and `toJSON()` wire values while rejecting unsupported non-plain objects, including
  session `sampleRate`/`channels` for PCM writers, and excluding `ui_properties` and
  observed output contracts) so hosts re-run only dirty batch regions on edit.
- Set `allowPendingBoundaries: true` on `CompileInput` when compiling before slow batch
  nodes complete: pending boundaries are marked with `pending: true` on `BatchBoundary`.
  Missing `batchTextures` derive a compatible provisional format from live consumers
  (such as `rgba16float`, falling back to `DEFAULT_PENDING_BATCH_TEXTURE` / `rgba8unorm`)
  and revalidate once published `batchTextures` arrive. Missing `batchPcm` entries emit
  schema-valid `buffer` slots with deterministic pending state keys; because
  `AudioExecutor::prepare` (`native/realtime/src/audio.cpp:231,290`) requires non-empty
  planar PCM for every referenced `bufferSlot`, hosts (WP19 `LiveSession`) must seed
  pending buffer slots with `createPendingPcmPlaceholder(slotId, session)` (1 silent
  frame at `session.sampleRate` and `session.channels`) until `SlotWrite` publishes
  prepared PCM. Running even one audio quantum on that 1-frame silent placeholder
  advances the `sample-player` cursor to frame `1` (`native/realtime/src/dsp.cpp:146,158`),
  and native `AudioStateStore::acquire` (`native/realtime/src/audio.cpp:302-304`) keys
  player state on `bufferSlot` without content generation; therefore, on pending->ready
  publication under the same `slotId`, WP19 must invalidate/reset `sample-player` state
  (by keying state on media generation/content hash or re-initializing/sending
  `NT_DSP_RESET`) so the newly published PCM starts at frame `0`. Default mode stays
  strict and rejects missing contracts.
- `report` lists every graph node's role: `liveNodes` (with `domain` and descriptor `kind`),
  `stoppedNodes` (every node that stopped the live-region walk, its `reason`, `detail`,
  `outputs`, and `slots`), `batchNodes`, and `inactiveNodes` (nodes reaching no live output).

Remaining deferred work belongs to later milestones: stateful controls shared across
domains (gated on WP22 `SignalHistory` / `signal.read` per design section 5.4 RT-F47/D7h
and `native/realtime/control.md`; `native/realtime/M1_STATUS.md:532` tracks ledger
reassignment), audio-to-render analysis taps (WP22), delayed feedback
(`FrameDelay`/`BlockDelay`, WP23), live-to-batch taps (WP27), and runner/editor
integration including live pending-slot seeding (WP19/WP20).
See the [deferral ledger](../../native/realtime/M1_STATUS.md#deferred-acceptance-work).
