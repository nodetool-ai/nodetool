# `native/protocol` (`nodetool_protocol`)

Qt-free, QuickJS-free C++20 data models, `nlohmann::json` codecs, strict Zod-compatible validators, and single-pass `refsOf` JSON scanner generated from `packages/protocol/src/api-schemas/`.

## Targets

- `nodetool_protocol_common`: `validation.h` (`ValidationResult`, `ValidationIssue`, `unknownFieldPaths`), `refs.h` (single-pass SAX `refsOf`), and `rules.h` (C++ mirrors of `packages/protocol/src/schema-rules/`).
- `nodetool_protocol_rows`: generated structs, codecs, and strict validators for `assets`, `jobs`, `threads`, `messages`, and `projects`.
- `nodetool_protocol_timeline`: generated structs, codecs, and strict validators for `timeline` documents and save inputs.
- `nodetool_protocol_workflows`: generated structs, codecs, and strict validators for `workflows` graphs and save inputs.
- `nodetool_protocol_scripts`: generated structs, codecs, and strict validators for `scripts` documents and save inputs.
- `nodetool_protocol_storyboards`: generated structs, codecs, and strict validators for `storyboards` documents and save inputs.
- `nodetool_protocol_sketch`: generated structs, codecs, and strict validators for `sketch` (image) documents and save inputs.
- `nodetool_protocol`: umbrella interface linking all seven targets.

## Regenerate

```bash
npx tsx packages/protocol/scripts/generate-protocol-cpp.ts
npx tsx packages/protocol/scripts/generate-protocol-cpp.ts --check
```

## Build & Test

```bash
cmake -S native/protocol -B native/protocol/build-release -DCMAKE_BUILD_TYPE=Release
cmake --build native/protocol/build-release --parallel
ctest --test-dir native/protocol/build-release --output-on-failure
```
