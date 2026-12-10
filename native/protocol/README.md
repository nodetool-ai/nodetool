# `native/protocol` (`nodetool_protocol`)

Qt-free, QuickJS-free C++20 data models, `nlohmann::json` codecs, strict Zod v4-compatible validators, and single-pass `refsOf` JSON asset scanner generated from `packages/protocol/src/api-schemas/`.

`native/rows` links `nodetool_protocol_rows` for typed row decoding, `native/documents` links `nodetool_protocol_common` and `nodetool_protocol_timeline` for strict save validation and `refsOf` closure scanning, and `native/timeline` links `nodetool_protocol_rows` and `nodetool_protocol_timeline`. The only external dependency is `nlohmann_json` (discovered via `find_package(nlohmann_json QUIET)` with a `FetchContent` fallback to v3.11.3). `CMAKE_AUTOMOC`, `CMAKE_AUTOUIC`, and `CMAKE_AUTORCC` are explicitly `OFF`.

## Targets & Dependencies

Defined in [CMakeLists.txt](CMakeLists.txt). All library targets compile as C++20 with `/W4` on MSVC or `-Wall -Wextra` elsewhere, and guard definitions with `if(NOT TARGET ...)` so host builds can include this directory via `add_subdirectory`.

| Target | Kind | Dependencies | Contents |
|---|---|---|---|
| `nodetool_protocol_common` | `STATIC` | `PUBLIC nlohmann_json::nlohmann_json` | [validation.h](include/nodetool/protocol/validation.h), [refs.h](include/nodetool/protocol/refs.h), [rules.h](include/nodetool/protocol/rules.h) and `src/{validation,refs,rules}.cpp`. |
| `nodetool_protocol_rows` | `STATIC` | `PUBLIC nodetool_protocol_common` | Generated structs, codecs, and strict validators for `assets`, `jobs`, `threads`, `messages`, and `projects`. |
| `nodetool_protocol_timeline` | `STATIC` | `PUBLIC nodetool_protocol_common` | Generated structs, codecs, and strict validators for `timeline` documents and save inputs. |
| `nodetool_protocol_workflows` | `STATIC` | `PUBLIC nodetool_protocol_common` | Generated structs, codecs, and strict validators for `workflows` graphs and save inputs. |
| `nodetool_protocol_scripts` | `STATIC` | `PUBLIC nodetool_protocol_common` | Generated structs, codecs, and strict validators for `scripts` documents and save inputs. |
| `nodetool_protocol_storyboards` | `STATIC` | `PUBLIC nodetool_protocol_common` | Generated structs, codecs, and strict validators for `storyboards` documents and save inputs. |
| `nodetool_protocol_sketch` | `STATIC` | `PUBLIC nodetool_protocol_common` | Generated structs, codecs, and strict validators for `sketch` (image) documents and save inputs. |
| `nodetool_protocol_jsscript` | `STATIC` | `PUBLIC nodetool_protocol_common` | Generated structs, codecs, and strict validators for `jsscript` (JS script) documents and save inputs. |
| `nodetool_protocol_application` | `STATIC` | `PUBLIC nodetool_protocol_common` | Generated structs, codecs, and strict validators for `application` (mini app) documents and save inputs. |
| `nodetool_protocol` | `INTERFACE` | `INTERFACE` all 9 static targets above | Umbrella target linking all protocol domains. |
| `tst_protocol` | Test executable (`PROJECT_IS_TOP_LEVEL AND BUILD_TESTING`) | `PRIVATE nodetool_protocol` | [tests/tst_protocol.cpp](tests/tst_protocol.cpp) — unit and 2,000-clip timeline sanity tests registered with CTest. |
| `protocol_parity_cli` | CLI executable (`PROJECT_IS_TOP_LEVEL AND BUILD_TESTING`) | `PRIVATE nodetool_protocol` | [tests/protocol_parity_cli.cpp](tests/protocol_parity_cli.cpp) — newline-delimited JSON stdin/stdout oracle for the TypeScript Zod/`refsOf` parity suite. |

## Public API

### Core Runtime (`nodetool_protocol_common`)

| Header | Namespace / Symbols | Behavior |
|---|---|---|
| [validation.h](include/nodetool/protocol/validation.h) | `nodetool::protocol`: `JsValue`, `PathSegment`, `RawIssue`, `ValidationIssue`, `ValidationResult`, `RefinementContext`, `formatIssuePath()`, `unknownFieldPaths()` | `JsValue` (`std::optional<nlohmann::json>`) distinguishes JS `undefined` (`std::nullopt`) from JSON `null` (`nlohmann::json(nullptr)`). On success, `ValidationResult::data` contains the normalized output (defaults applied, unknown keys stripped on non-strict schemas, string trims/case overwrites applied). On failure, `ValidationResult::issues` and `issuesJson()` match Zod v4 issue objects. `unknownFieldPaths()` returns sorted dotted paths (matching [strict-schema.ts](../../packages/protocol/src/api-schemas/strict-schema.ts)) when every failure is an `unrecognized_keys` error, or `std::nullopt` otherwise. `detail::` implements UTF-16 length counting (`utf16Length`), JS safe-integer checks, ECMA-262 whitespace trimming, intersection merging, and hand-coded fast paths in `matchRegex()` for 32-hex IDs, `#RRGGBB`, numeric record keys, and standard base64. |
| [refs.h](include/nodetool/protocol/refs.h) | `nodetool::protocol`: `refsOf(std::string_view)`, `isAssetId(std::string_view)` | Single-pass `nlohmann::json::sax_parse` mirror of [closure.ts](../../packages/protocol/src/closure.ts) `refsOf()`. Returns deduplicated, lexicographically sorted 32-lowercase-hex asset IDs from: `asset://` locators, `/api/storage/<id>.<ext>` and `/api/storage/<owner>/<id>_{thumb,proxy}.<ext>` URLs, 32-hex values (or nested arrays of them) under keys matching `/(?:asset\|entity)_?ids?$/i`, 32-hex object keys under keys matching `/by_?asset_?id$/i`, and `ntlayer:` base64 JSON sketch layer envelopes. Falls back to scanning raw text as one string when input is not valid JSON. |
| [rules.h](include/nodetool/protocol/rules.h) | `nodetool::protocol::rules` (31 functions) | C++20 mirrors of `packages/protocol/src/schema-rules/`: `common.ts` (2), `timeline.ts` (15), `production.ts` (8), `storyboards.ts` (3), `js-scripts.ts` (1), and `applications.ts` (2), invoked by generated validators for `refine` / `superRefine` / `preprocess` checks (e.g., `stepRowShape`, `controllerLaneShape`, `candidateResultFits`, `cameraFromSentence`, `screenplayReferences`). |

### Generated Domains (`include/nodetool/protocol/generated/`)

Each domain emits three headers (`<domain>_types.h`, `<domain>_codecs.h`, `<domain>_validators.h`) and two sources (`src/generated/<domain>_codecs.cpp`, `src/generated/<domain>_validators.cpp`) in namespace `nodetool::protocol::<domain>`.

| Domain | CMake Target | Namespace | Generated Codec & Validator Roots |
|---|---|---|---|
| `assets` | `nodetool_protocol_rows` | `nodetool::protocol::assets` | `assetResponse`, `listOutput` |
| `jobs` | `nodetool_protocol_rows` | `nodetool::protocol::jobs` | `jobResponse`, `listOutput` |
| `threads` | `nodetool_protocol_rows` | `nodetool::protocol::threads` | `threadResponse`, `listOutput` |
| `messages` | `nodetool_protocol_rows` | `nodetool::protocol::messages` | `messageResponse`, `listOutput` |
| `projects` | `nodetool_protocol_rows` | `nodetool::protocol::projects` | `projectResponse`, `projectListOutput` |
| `timeline` | `nodetool_protocol_timeline` | `nodetool::protocol::timeline` | `timelineDocument`, `timelineSequenceResponse`, `timelineSequenceListItem`, `timelineListOutput`, `patchTimelineInput`, `timelineUpdateInput`, `timelineUpdateOutput` |
| `workflows` | `nodetool_protocol_workflows` | `nodetool::protocol::workflows` | `graph`, `workflowResponse`, `updateInput`, `updateOutput`, `autosaveInput`, `autosaveOutput`, `listOutput` |
| `scripts` | `nodetool_protocol_scripts` | `nodetool::protocol::scripts` | `scriptDocument`, `scriptResponse`, `scriptListItem`, `scriptListOutput`, `patchScriptInput`, `scriptUpdateInput`, `scriptUpdateOutput` |
| `storyboards` | `nodetool_protocol_storyboards` | `nodetool::protocol::storyboards` | `storyboardDocument`, `storyboardResponse`, `storyboardListItem`, `storyboardListOutput`, `patchStoryboardInput`, `storyboardUpdateInput`, `storyboardUpdateOutput` |
| `sketch` | `nodetool_protocol_sketch` | `nodetool::protocol::sketch` | `imageDocumentData`, `imageDocumentResponse`, `imageDocumentListItem`, `imageDocumentListOutput`, `patchImageDocumentInput`, `imageDocumentUpdateInput`, `imageDocumentUpdateOutput` |
| `jsscript` | `nodetool_protocol_jsscript` | `nodetool::protocol::jsscript` | `jsScriptDocument`, `jsScriptResponse`, `jsScriptListItem`, `jsScriptListOutput`, `patchJsScriptInput`, `jsScriptUpdateInput`, `jsScriptUpdateOutput` |
| `application` | `nodetool_protocol_application` | `nodetool::protocol::application` | `applicationDocument`, `applicationResponse`, `applicationListItem`, `applicationListOutput`, `patchApplicationInput`, `applicationUpdateInput`, `applicationUpdateOutput` |

Generated header conventions:

- **`*_types.h` stays `<nlohmann/json.hpp>`-free**: open payloads use `OpaqueJson` (canonical raw JSON string), nullable optional keys use `Nullable<T>` to distinguish omitted keys from explicit `null`, unrecognized or type-mismatched fields during decoding are captured in `extras`, and `omittedFields_` (`std::bitset<N>`) tracks absent fields for lossless round-tripping.
- **`*_codecs.h` provides `fromJson_<Type>(const nlohmann::json&)` and `toJson(const <Type>&)` / `toJson_<Type>`**: codecs are permissive and do not run Zod refinements; call `validate_<root>` first when enforcing schema rules or applying Zod defaults/preprocessors.
- **`*_validators.h` provides `validate_<root>` overloads**: each root exposes both `validate_<root>(const nlohmann::json&)` and `validate_<root>(const JsValue&)` (so callers can pass `std::nullopt` for JS `undefined`).

## Ownership, Threading & Invariants

- **Value semantics**: `JsValue`, `ValidationIssue`, `ValidationResult`, and every generated DTO struct are plain value types safe to copy or move across threads.
- **Stateless APIs**: `refsOf()`, `isAssetId()`, `formatIssuePath()`, `unknownFieldPaths()`, all functions in `nodetool::protocol::rules`, and every generated `validate_*`, `fromJson_*`, and `toJson` function are stateless and thread-safe.
- **Validation scratch state**: `RawIssue` vectors and `RefinementContext` live on the calling thread's stack for the duration of a single `validate_*` call; do not share a `RefinementContext` across threads.
- **No mutable global state**: lookup tables in generated `*_validators.cpp` (`kVals*`) and `refs.cpp` are `const` function-local statics initialized once under C++20 thread-safe initialization.
- **Zero-DOM `refsOf` scan**: `refsOf()` streams JSON through `nlohmann::json::sax_parse` with only a small frame stack on valid JSON; the only DOM parse happens on the decoded payload of an `ntlayer:` base64 envelope.
- **Object key order**: `nlohmann::json` stores object entries in sorted `std::map` order, so sibling record/map validation issues can appear in alphabetical key order rather than JavaScript insertion order.

## Usage & Integration

### CMake

Link only the domain targets you need, or `nodetool_protocol` for all domains:

```cmake
if(NOT TARGET nodetool_protocol_timeline)
    add_subdirectory(../protocol ${CMAKE_CURRENT_BINARY_DIR}/protocol)
endif()

target_link_libraries(my_target PRIVATE nodetool_protocol_common nodetool_protocol_timeline)
```

### C++

Validate raw JSON before decoding into typed structs, and inspect `unknownFieldPaths()` to surface `UNKNOWN_FIELDS` errors:

```cpp
#include <nodetool/protocol/generated/timeline_codecs.h>
#include <nodetool/protocol/generated/timeline_validators.h>
#include <nodetool/protocol/refs.h>
#include <nodetool/protocol/validation.h>

auto res = nodetool::protocol::timeline::validate_timelineUpdateInput(payloadJson);
if (!res.success) {
    if (const auto unknown = nodetool::protocol::unknownFieldPaths(res.issues)) {
        // Every issue was an unrecognized key on a strict schema.
    }
    const nlohmann::json issues = res.issuesJson();
} else if (res.data.has_value()) {
    const auto update = nodetool::protocol::timeline::fromJson_TimelineUpdateInput(*res.data);
    const auto refs = nodetool::protocol::refsOf(res.data->dump());
}
```

## Code Generation

Never edit files under `include/nodetool/protocol/generated/` (30 headers) or `src/generated/` (20 sources) by hand. Regenerate from `packages/protocol/src/api-schemas/` (plus `production-authoring.ts` for shared schema names) and verify drift with:

```bash
npx tsx packages/protocol/scripts/generate-protocol-cpp.ts
npx tsx packages/protocol/scripts/generate-protocol-cpp.ts --check
```

## Build & Test

### Standalone Release Build & CTest

```bash
cmake -S native/protocol -B native/protocol/build-release -DCMAKE_BUILD_TYPE=Release
cmake --build native/protocol/build-release --parallel
ctest --test-dir native/protocol/build-release --output-on-failure
```

### Sanitizer Builds (ASan+UBSan and TSan)

```bash
cmake -S native/protocol -B native/protocol/build-asan -DCMAKE_BUILD_TYPE=RelWithDebInfo \
  -DCMAKE_CXX_FLAGS="-fsanitize=address,undefined -fno-omit-frame-pointer"
cmake --build native/protocol/build-asan --parallel
ctest --test-dir native/protocol/build-asan --output-on-failure

cmake -S native/protocol -B native/protocol/build-tsan -DCMAKE_BUILD_TYPE=RelWithDebInfo \
  -DCMAKE_CXX_FLAGS="-fsanitize=thread -fno-omit-frame-pointer"
cmake --build native/protocol/build-tsan --parallel
ctest --test-dir native/protocol/build-tsan --output-on-failure
```

### TypeScript Zod & `refsOf` Parity Suite

`packages/protocol/tests/protocol-cpp/protocol-cpp-parity.test.ts` spawns `protocol_parity_cli` (searching `NODETOOL_PROTOCOL_PARITY_CLI`, `native/protocol/build-release/protocol_parity_cli`, `native/protocol/build-asan/protocol_parity_cli`, and `native/protocol/build/protocol_parity_cli`) and compares verdicts, normalized outputs, issue multisets, `unknownFieldPaths`, and `refsOf` against TypeScript Zod across all 10 domains. Set `NODETOOL_REQUIRE_PROTOCOL_CPP=1` to fail instead of skipping when the binary is absent:

```bash
NODETOOL_REQUIRE_PROTOCOL_CPP=1 node scripts/run-vitest.mjs run \
  packages/protocol/tests/protocol-cpp/protocol-cpp-parity.test.ts
```

## Related

- [native/AGENTS.md](../AGENTS.md) — native C++ ownership, threading, sanitizer, and lint rules
- [native/rows/README.md](../rows/README.md) — typed row store backed by `nodetool_protocol_rows`
- [native/documents/README.md](../documents/README.md) — local document store using `nodetool_protocol_common` and `nodetool_protocol_timeline`
- [native/timeline/README.md](../timeline/README.md) — timeline host consuming `nodetool_protocol_rows` and `nodetool_protocol_timeline`
- [native/storyboard/README.md](../storyboard/README.md) — storyboard UI and Markdown codec
- [packages/protocol/README.md](../../packages/protocol/README.md) — canonical TypeScript protocol package
- [generate-protocol-cpp.ts](../../packages/protocol/scripts/generate-protocol-cpp.ts) — C++20 code generator
- [protocol-cpp-parity.test.ts](../../packages/protocol/tests/protocol-cpp/protocol-cpp-parity.test.ts) — C++/Zod parity contract test
