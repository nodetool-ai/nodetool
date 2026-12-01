# Realtime plan IR v1

[plan-v1.schema.json](plan-v1.schema.json) is the canonical JSON Schema for the
prepare-time description. The native build embeds this same file. The
[TypeScript compiler](../../../packages/realtime-compiler/README.md) prepares
its bundled schema asset from this file during builds and tests. It maintains
no second schema. The native checker supports only the keywords used here and rejects
an unsupported keyword instead of ignoring it.

The schema is provisional under [M1's status and assumptions](../M1_STATUS.md).
`schemaVersion` identifies the wire format. `revision` identifies a plan edit.
Session rate, quantum, channel layout, dimensions and seed are explicit data.

## References and lifetimes

Audio inputs identify a producer graph node and its output-port index. Audio
outputs identify physical buffer declarations. This separates logical edges
from buffer reuse. The loader rejects overlapping lifetimes and unwritten
sink buffers. Without an explicit in-place kernel contract, a kernel cannot
overwrite a buffer it reads in the same call.

Texture inputs identify a texture slot or a render-pass node. Each producer
carries format, size rule, color-space tag and alpha mode. A consumer's trusted
host registry provides its input contracts. Alpha mismatches require an explicit
conversion pass. Color-space mismatches warn, as specified by design section
6.2. A pass output's alpha mode must equal its module's declared output, so only
a conversion module such as `alpha.premulToStraight@1` produces straight alpha.
A presented pass must be premultiplied. An `rgba16float` pass output needs a
module with float output. The offline catalog host grants it to fragment modules
and to compute modules whose catalog entry has a `working` float storage
specialization.

Host input contracts may mark an input optional. Missing required inputs and
unknown input names are rejected. Optional inputs that are supplied still
receive the same source, format and alpha validation. The offline catalog host
derives these flags from the shader catalog, not from plan input data.

Control registers are scoped to their audio or render domain. Each register
has one producer. Stateful node identities may occur only once. The prepare
step will lower this description into instructions before execution.

Parameter identity is the pair `(node, field)`. Loading against a previous
validated description rejects a changed slot number for an unchanged identity.
Audio sinks carry the compiler's upstream `subgraphHash`. The loader checks its
representation, not the compiler's hash calculation.

Scalar audio parameters support `none`, `ramp` and `onePole` smoothing. Only
`onePole` requires a `timeConstant` in seconds, greater than zero and at most 60.
The [audio contracts](../audio.md) define sample timing and snapshot retention.

An optional `audioControl` parameter field names an audio-domain control
register. The loader requires a producer in that domain and a scalar initial
value. The offline host checks the prepared register width and resolves sparse
parameter slots into a dense snapshot before execution. It samples bindings
at each quantum endpoint. Unbound parameters retain their plan values.

Optional `renderConstant` and `audioConstant` fields name the `constant`
register that a param initializes in the render and audio control domains. The
executors will replace that register with the param table value by the param's
sync policy. The loader requires a register of each param's own in each named
domain, a `constant` producer whose value count equals the param's width and
`none` smoothing. A param with both fields must be `synced`. One with only
`renderConstant` cannot be `audio`, and one with only `audioConstant` cannot be
`immediate`. A param that names either field cannot carry `audioControl`.

The `sync` field is `immediate`, `audio` or `synced` (design section 11.1). An
audio kernel cannot read an `immediate` parameter. The loader rejects it with
reason `param_sync`. The [live session](../README.md#params-synced-changes-and-events)
implements the synced handoff.

Audio nodes can carry `delayFrames` and `bufferSlot` structural fields. The
[audio executor](../audio.md) permits them only for `delay` and `sample-player`
respectively, validates the binding, and allocates state during preparation.

The host registry, not the untrusted plan, declares which operations exist and
which nodes provide delayed inputs. Removing those incoming dependencies must
leave each domain acyclic. Audio nodes and render passes must already be
topologically ordered after accounting for delayed inputs. Delayed audio inputs
remain live through the end of the quantum for the later delay-write phase.

## Loading

`loadPlan` allocates and validates on the prepare thread, returning a unique
owner of a const JSON description or a diagnostic with graph node, reason and
detail. It never changes the caller's active plan. Executors must lower the
description during preparation, never parse JSON during a frame or quantum.

Documents are limited to 64 MiB. Schema arrays are bounded, and register counts
are bounded independently. Cycle and liveness checks traverse their inputs
without recursive graph walks. Fixtures include a large chain and its cyclic
variant.

The core has no Qt, QuickJS, GPU or audio-device dependency. It reuses the graph
runner's pinned nlohmann JSON version and archive hash. Sanitizer presets and
the native core CI job exercise the loader. They do not supply M0's missing
hardware evidence.
