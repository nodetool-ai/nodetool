# Native Media Store

Follow the [native ownership and threading rules](../AGENTS.md). Keep core
`nodetool_media_store` (`MediaStore`, `MediaLease`, `ByteReader`, `MediaGrants`,
`Cache`, `Partial`, `RangeScheduler`, local store, fake store, and the
transport-agnostic `RangeFetcher` adapter) independent of Qt and QuickJS.

Keep the Qt6-backed remote transport and remote store isolated in
`nodetool_media_store_remote` (`src/remote_qt_transport.cpp`,
`src/remote_store.cpp`) until `nodetool_net` replaces `Qt6::Network`.

Local media readers retain the opened descriptor and use positional reads.
Derive the revision from that handle.
