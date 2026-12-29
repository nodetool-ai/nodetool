# @nodetool-ai/service-runtime

Lightweight helper package providing `connectDaemon` and `binaryName` for
`@nodetool-ai/native-runtime-<platform>-<arch>` resolution.

Live document sessions (`workflow`, `timeline`, `script`, `storyboard`) and
asset deletion guards now run directly inside `nodetool-daemon`
(`documents.live.v1`) and `@nodetool-ai/document-services/backend`.
