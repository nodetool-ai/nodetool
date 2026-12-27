---
name: code-review
description: "Review a diff, branch, or PR for correctness, repository standards, and spec coverage. Report evidence-backed findings."
---

# Code Review

One agent reviews the diff in one pass: read the risky parts of the diff, verify
each candidate finding against the code, then report. The review
is read-only unless the user also asked for fixes.

A finding is a claim with evidence: a `file:line`, and either a concrete
failure scenario or a cited repository rule. A suspicion without evidence is a
candidate. Verify it or drop it.

## Process

### 1. Pin the diff

Use the fixed point the user named: a SHA, branch, tag or PR. With none named:

- Working tree: `git diff`, `git diff --cached`, and untracked files from `git status`.
- Branch or PR: `git diff $(git merge-base origin/main HEAD)...HEAD`. Fetch a PR branch first.

Start with `git diff --stat` and `git log --oneline`. They confirm the ref and
show the size. Do not print the whole diff yet.

When the user or the author names a part of a larger commit, review that part.
Name the rest as not reviewed.

### 2. Find the spec and the rules

- Spec: what the conversation agreed, the plan the user named, the issue in the
  commit message, or the one matching file under `docs/plans/`. Read only the
  section for this change. With no spec, say so and review the other two axes.
- Rules: the root `AGENTS.md` is already in context in most hosts. Do not read it
  again. Open one section of the
  [Development Standards](../../../docs/DEVELOPMENT_STANDARDS.md) or of an area
  `AGENTS.md` only to confirm a rule that a finding cites.

### 3. Load only the checklist sections the diff touches

| The diff touches | Read |
|---|---|
| `packages/`, `web/`, `electron/`, `mobile/` | The matching section of [typescript-web.md](references/typescript-web.md) |
| `native/` (C++, QML, CMake) | [native-cpp-qt.md](references/native-cpp-qt.md) |
| CMake, `.github/workflows/`, `scripts/`, `package.json`, check tools, agent-facing tools, docs | The matching section of [ci-build.md](references/ci-build.md) |
| A design question with no documented rule | [smell-baseline.md](references/smell-baseline.md) |

For a changed test, ask three questions. They need no checklist:

1. Which line of the change, when removed, makes this test fail?
2. Does it drive the same input as the user, or does it set the state directly?
3. Does the test runner's include pattern match the file?

### 4. Read the diff and the code around it

Read in order of risk, and stop when the remaining files cannot change the
result:

1. Code that writes, deletes, saves, bills or crosses a process boundary.
2. New logic with state, async work or concurrency.
3. The tests for 1 and 2.
4. Styles, copy, renames and moved code: skim.

Skip lockfiles, generated files and snapshots. Check that their input changed.
Read a file by its hunks (`git diff -U5 <range> -- <file>`), and open the whole
function only when the hunk does not answer the question. Search for the callers
of a changed signature, type or message, and open only those the change can break.
Keep one tool result under about 400 lines, and do not read the same lines twice.

Compare the claims of the commit message or the author with the code. Collect
candidates on three axes:

- **Correctness**: wrong behavior, crash, data loss, race, lifetime error,
  security hole, broken build, a test that cannot fail.
- **Standards**: a violation of a written repository rule.
- **Spec**: find the code for each requirement in the spec. Record
  requirements that are missing, wrong, or partial, and behavior the spec did
  not request.

### 5. Verify each candidate

For each candidate, open the cited code and trace the path that fails. Name the
input, state, thread interleaving or build configuration that triggers it. Run
a targeted check when reading cannot settle the question. Do not repeat a check
that the author reported unless a finding puts it in doubt. Examples:
one test, one `ctest -R`, one `rg` enumeration, `--dry-run` of the affected-test
selection.
Drop a candidate that the code refutes. Keep an unresolved one only as a
question in the "Not verified" part of the report.

A claim about "all" call sites needs an enumeration. A comment in the code is
a hypothesis about behavior, and the code decides.

After you make fixes on request, run the
[mandatory post-change verification](../../../AGENTS.md#mandatory-post-change-verification).

### 6. Report

Send findings through the `ReportFindings` tool when the host provides it.
Otherwise use the format below. Do not print findings twice. Order by severity,
then group by axis.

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

- **Spec coverage**: the partial and missing requirements, with the location. One
  line when all are covered. Omit when no spec exists.
- **Verified**: the commands you ran and their results, one line each.
- **Not verified**: what you did not run or could not check, such as sanitizer
  builds, other platforms, CI, or visual output.

A review with no findings is a valid result. State what you checked.
