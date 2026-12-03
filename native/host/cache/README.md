# Host media cache

Qt-free whole-file cache for [M2](../../../docs/plans/native-apps/host-interface-native.md#12-migration).
Configure `native/host/server` to build its tests with the server and fake.

`Cache` synchronizes admission, eviction and sign-out. Work owns filesystem
operations. A writer serializes buffers with its entry mutex. Leases and
readers retain the entry and its descriptor independently. Pending readers
wait for whole-file publication and wake on caller stop, store stop or error.
OS shared locks protect completed files across cache instances and processes.
Publication holds the variant lock. Each cache instance locks its own staging
folder. Startup removes only abandoned staging folders.

Changes from `AssetCache`:

- Version/size-only `.part`/`.total` resume becomes `Partial`
  (`partial.h`): 256 KiB blocks, strong validators, a CRC-checked bitmap and
  the 6-slot `RangeScheduler`. `Cache::acquire` does not use it yet.
- Fetches from different processes use separate staging files instead of
  holding a variant lock for the entire transfer. Completed files are shared.
- `protect(path)` becomes lease and reader pins. Cloning writes no files.
- Lossy path sanitization becomes collision-resistant encoding. Payloads use
  `.media` because readers receive descriptors, never filenames.
- `NODETOOL_TIMELINE_CACHE_BUDGET_MB` becomes `Options::budget`, retaining the
  default budget. A shared library does not read timeline-specific settings.
- Qt lock-file stale-time heuristics become OS locks released after a crash.
- Blocking `fetch` and `onReady` under the folder lock become `acquire`,
  `whenComplete` and queued progress. Callers need not wait for media to open
  a document, and callbacks run outside cache locks.
