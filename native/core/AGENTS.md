# Native Core

Follow the [native ownership and threading rules](../AGENTS.md). Keep
`nodetool_core` independent of Qt, QuickJS, JSON, and domain modules. Its
public headers use C++20 and the standard library only.
