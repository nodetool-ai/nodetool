# Native Host core

Follow the [native ownership and threading rules](../../AGENTS.md). Keep
`nodetool_host_core` independent of Qt and QuickJS. Its public headers use
C++20 and the standard library.

Local media readers retain the opened file and use positional reads.
Derive the revision from that handle. See the [media design](../../../docs/plans/native-apps/host-interface-native.md#41-cases).
