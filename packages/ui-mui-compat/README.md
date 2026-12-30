# NodeTool UI MUI Compatibility

Private `F5` compatibility package holding raw MUI passthroughs (`muiReexports.ts`)
and MUI theme helpers (`useTheme`, `Theme`, `SxProps`) for `web/` while `@nodetool-ai/ui`
(`F1`) migrates off MUI and Emotion.

This package is restricted to layer `F5`. No `F0`, `FS`, `F1`, `F2`, `F3`, or
`F4` package may depend on or import `@nodetool-ai/ui-mui-compat`.
