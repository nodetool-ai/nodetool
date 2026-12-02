# Fake Host

`nodetool_host_fake` implements the media Host contract over a scripted,
in-memory `Link`. It links only `nodetool_host_core`.

Create a shared `Link`, call `put` with metadata and initial bytes, then pass it
in `FakeOptions` to `fake::make`. `append` makes more bytes readable and publishes
progress for acquired entries. `put` replaces the scripted revision. Existing
leases retain their original revision. Resolve again to acquire the replacement.
Per-entry errors survive batch resolution and are returned by `acquire`.

Capability flags are immutable after open. Roots and project scope are updated
under the session mutex. `grants()` returns a copy so readers cannot race scope
changes. Grants are checked before resolution memory and scripted lookups.
File roots use lexical containment because this backend reads only memory.

Readers and completion waiters retain their own entry and session stop token.
Host shutdown wakes them before waiting on Work. A caller can supply a shared
`Lane` to retry and join a timed-out worker after Host destruction. There are no
detached threads or process-global registries.

```sh
cmake -S native/host/fake -B <build> -DCMAKE_EXPORT_COMPILE_COMMANDS=ON
cmake --build <build> --target tst_host_media tst_host_operations tst_host_fake
ctest --test-dir <build> --output-on-failure -j 1
```
