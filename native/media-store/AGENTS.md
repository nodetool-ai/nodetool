# Native Media Store

Follow the [native ownership and threading rules](../AGENTS.md). Keep
`nodetool_media_store` (`MediaStore`, `MediaLease`, `ByteReader`, `MediaGrants`,
`Cache`, `Partial`, `RangeScheduler`, local store, fake store, the
transport-agnostic `RangeFetcher` adapter, and the `nodetool_net`-backed remote
store) independent of Qt and QuickJS.

`nodetool_media_store_remote` is an `ALIAS` target for `nodetool_media_store`.

Local media readers retain the opened descriptor and use positional reads.
Derive the revision from that handle.
