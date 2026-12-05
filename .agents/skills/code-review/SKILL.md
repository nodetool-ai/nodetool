---
name: code-review
description: "Review a diff, branch, or PR for correctness, repository standards, and spec coverage. Report evidence-backed findings."
---

# Code Review

One agent reviews the diff in one pass: read the diff, read the surrounding
code, verify each candidate finding against the code, then report. The review
is read-only unless the user also asked for fixes.

A finding is a claim with evidence: a `file:line`, and either a concrete
failure scenario or a cited repository rule. A suspicion without evidence is a
candidate. Verify it or drop it.

## Process

### 1. Pin the diff

Use the fixed point the user named: a SHA, branch, tag or PR. With none named:

- Working tree: `git diff`, `git diff --cached`, and untracked files from `git status`.
- Branch or PR: `git diff $(git merge-base origin/main HEAD)...HEAD`. Fetch a PR branch first.

Confirm the ref resolves (`git rev-parse`) and the diff is non-empty. List the
commits with `git log <fixed-point>..HEAD --oneline`.

### 2. Find the spec and the rules

- Spec: the plan or spec the user named, then issue references in commit
  messages, then a file under `docs/plans/`, `docs/`, or `.scratch/` that
  matches the branch. With no spec, say so in the report and review the other
  two axes.
- Rules: [AGENTS.md](../../../AGENTS.md),
  [Development Standards](../../../docs/DEVELOPMENT_STANDARDS.md), and the
  `AGENTS.md` of each area the diff touches.

### 3. Load the checklists the diff touches

| The diff touches | Read |
|---|---|
| `packages/`, `web/`, `electron/`, `mobile/` | [typescript-web.md](references/typescript-web.md) |
| `native/` (C++, QML, CMake) | [native-cpp-qt.md](references/native-cpp-qt.md) |
| Tests, CMake, `.github/workflows/`, `scripts/`, `package.json`, check tools, agent-facing tools, docs | [ci-build.md](references/ci-build.md) |
| Design questions with no documented rule | [smell-baseline.md](references/smell-baseline.md) |

Almost every diff adds or changes a test, so read `ci-build.md` by default.

### 4. Read the diff and the code around it

Read each changed function in full, then its callers and the consumers of each
changed type, signal, message or tool result. Read every commit message and
compare its claim with its diff. Collect candidates on three axes:

- **Correctness**: wrong behavior, crash, data loss, race, lifetime error,
  security hole, broken build, a test that cannot fail.
- **Standards**: a violation of a written repository rule.
- **Spec**: for each requirement in the spec, find the code and the test that
  implement it. Record requirements that are missing, wrong, or partial, and
  behavior the spec did not request.

### 5. Verify each candidate

For each candidate, open the cited code and trace the path that fails. Name the
input, state, thread interleaving or build configuration that triggers it. Run
a targeted check when reading cannot settle the question: one test, one
`ctest -R`, one `rg` enumeration, `--dry-run` of the affected-test selection.
Drop a candidate that the code refutes. Keep an unresolved one only as a
question in the "Not verified" part of the report.

A claim about "all" call sites needs an enumeration. A comment in the code is
a hypothesis about behavior, and the code decides.

After you make fixes on request, run the
[mandatory post-change verification](../../../AGENTS.md#mandatory-post-change-verification).

### 6. Report

Send findings through the `ReportFindings` tool when the host provides it.
Otherwise use the format below. Order by severity, then group by axis.

## Severity

| Severity | Meaning | Evidence required |
|---|---|---|
| `important` | The diff introduces wrong behavior, a broken or unrun test, or breaks a written rule | The trigger, or the rule with a link |
| `pre_existing` | A real defect in code the diff did not change | The same evidence, kept in its own section |
| `nit` | Small and optional | One sentence, and only when it helps the author |

State doubt instead of raising the severity.

## Scope

- Report what the diff adds or changes. A defect in untouched code is
  `pre_existing`.
- Leave formatting, import order and anything `npm run lint`,
  `npm run typecheck`, `npm run lint:native` or `qmllint` reports to those
  tools. Run the tool and quote its output when it fails.
- A preference with no written rule and no consequence is not a finding.
- For filler comments, dead abstractions and prose slop, give one pointer to
  [unslop](../unslop/SKILL.md).

## Report format

```
[important][correctness] native/chat/src/ChatSession.cpp:214
The reply lambda captures `this` and runs after the network reply.
Scenario: the user closes the panel during a request. `ChatSession` is
destroyed, the reply arrives, and the lambda writes to freed memory.
Fix: capture `QPointer<ChatSession>` and return when it is null (native rule 12).
```

Close with three parts:

- **Spec coverage**: each requirement as covered, partial or missing, with the
  location. Omit when no spec exists.
- **Verified**: the commands you ran and their results.
- **Not verified**: what you did not run or could not check, such as sanitizer
  builds, other platforms, CI, or visual output.

A review with no findings is a valid result. State what you checked.
