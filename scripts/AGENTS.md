# Scripts Guidelines

**Navigation**: [Root AGENTS.md](../AGENTS.md) → **Scripts**

## Usage

```bash
# From the repo root
npm run build            # Build all packages
npm run test             # Run the web, electron, and mobile tests
npm run test:packages    # Run the backend package tests
npm run test:affected    # Run only the suites that depend on changed code
                         # (scripts/test-affected.mjs; rules pinned by
                         #  scripts/__tests__/test-affected.test.mjs)
npm run check:editor-boundaries -- --report
npm run test:editor:packed -- --base origin/main --list
node scripts/ci-plan.mjs plan --base <sha>
                         # Which CI quality-gate legs a diff needs (same
                         # mapping; rules pinned by scripts/__tests__/ci-plan.test.mjs)
npm run crap -- --base origin/main --run-coverage --threshold 30
                         # CRAP scores for changed TypeScript functions
                         # (scripts/crap-score.mjs; rules pinned by
                         #  scripts/__tests__/crap-score.test.mjs)
node scripts/code-health.mjs coverage --shard 1/3 && node scripts/code-health.mjs report
                         # Per-package complexity, coverage, CRAP and anti-slop
                         # dashboard in .code-health/site/ (nightly in
                         # .github/workflows/code-health.yml; rules pinned by
                         # scripts/__tests__/code-health.test.mjs)
npm run code-health:native
                         # Coverage, complexity, CRAP and HTML dashboard for
                         # native/* in .code-health/native/site/ (pinned by
                         # scripts/__tests__/code-health-native.test.mjs)
npm run generate:logos   # Regenerate every logo, favicon and app icon from
                         # brand/nodetool-logo.svg (scripts/generate-logos.mjs
                         # lists each target file, size and padding)
npm run clean            # Remove build artifacts and dependencies
npm run clean:build      # Remove build artifacts only
./scripts/setup-agent-env.sh  # Prepare a fresh agent container (see Root AGENTS.md)
```

## Browser editor checks

[The import audit](check-editor-boundaries.mjs) follows imports from the
editor packages and web adapters. Keep [the baseline](../web/editor-boundary-baseline.json)
in sync with removals using `npm run check:editor-boundaries -- --write`.
CI compares changes with the merge base. A new forbidden dependency fails
the check even if someone updates the baseline. Legacy editor paths can
only forward exports. The audit verifies the source behind web-only
aliases and rejects those imports in other consumers. Before removing
a re-export, check the last section of `--report` for tests, mocks and
stories that still use it. These callers stay outside the production
baseline.

[The browser check](editor-packed-consumer.mjs) installs local tarballs in
a temporary directory, typechecks the [fixture](fixtures/), builds it with
Vite and opens it in Chromium. Run `npm run build:packages` and
`npx playwright install chromium` first. Use
`npm run test:editor:packed -- jsscript-editor` for one package or
`npm run test:editor:packed -- --base origin/main` for affected editors
and hosts. The latter includes uncommitted changes. The UI fixture also
checks the opt-in fonts entry point in a separate install. Host-only
fixtures must install without UI dependencies. Pass `--report <dir>`
to save the dependency tree, build manifest and browser requests. Each
report compares the files Vite emitted with the files the fixture used.
The byte totals count each file once. Gzip sizes estimate compression
per file and exclude HTTP headers.

The [Timeline script bundler](lib/timeline-browser-bundle.mjs) packages
the benchmark probes and game sample as individual browser modules.
Use `npm run test:affected -- scripts/lib/timeline-browser-bundle.mjs`
to check the assets and public imports without rendering media.

## Rules for Build Scripts

- Start bash scripts with `#!/bin/bash` and `set -e` (exit on error).
- Start Python scripts with `#!/usr/bin/env python3`.
- Always validate prerequisites before running (check for required tools).
- Provide meaningful error messages on failure.
- Use `trap` for cleanup in bash scripts.
- Make scripts idempotent — safe to run multiple times.
- Detect CI environment via `$CI` variable and adjust behavior accordingly.
- Use platform detection (`uname -s`) for cross-platform scripts.

## Environment Variables

- `NODE_ENV` — Build environment (`development` / `production`)
- `CI` — CI environment indicator
