# Generation Providers over MCP OAuth Connections

**Status:** Draft for review. No code changes are included.
**Issue:** [#8414](https://github.com/nodetool-ai/nodetool/issues/8414)
**Reviewers:** NodeTool maintainers
**Related:** [Media generation tracking](../media-generation-tracking-design.md), [Generation recovery](generation-recovery.md), [Provider webhooks](provider-webhooks.md), [NodeTool as an MCP OAuth server](../mcp-oauth-design.md), [Permission gate](../../packages/agents/docs/permission-gate.md)

## 1. Summary

A filmmaker with a Kling or ElevenLabs plan should be able to sign in once,
choose that account in the storyboard, and get a finished take on the shot.
Two parts are missing. NodeTool cannot complete an OAuth sign-in to a remote
MCP server, and it has no general contract for turning a connected MCP server
into a generation provider.

This design proposes:

1. An OAuth mode for external HTTP MCP servers, with presets for Kling and
   ElevenLabs. The connected tools work in the agent and the Call MCP Tool node.
2. A reviewed **service profile** per service. A profile maps the service's
   tools onto NodeTool's provider methods. The Kling adapter already on `main`
   becomes the first profile. ElevenLabs is the second.
3. Account billing as a separate, visible choice, with its own approval rule
   and no fallback to an API key.
4. Durable submission and recovery for these jobs, on the generation ledger
   that fal uses today.

**Answer to the question in the issue:** start with reviewed profiles shipped
with NodeTool. Defer descriptions published by servers until two profiles
exist and a second party wants to publish one. Section 8 gives the reasons.

## 2. Background

### 2.1 What exists

| Area | Current state |
|---|---|
| External MCP client | [`external-mcp.ts`](../../packages/websocket/src/external-mcp.ts) stores servers per user, moves literal credentials to encrypted secrets, and shares one [`McpClientPool`](../../packages/agents/src/tools/external-mcp-tools.ts) per user per process |
| Workflow access | [`ExternalMcpAccess`](../../packages/runtime/src/external-mcp-access.ts) lets providers and nodes reach only the run owner's servers |
| Kling over MCP | [`kling-mcp-provider.ts`](../../packages/runtime/src/providers/kling-mcp-provider.ts) is on `main` (merged as #8646 from the work in #8640). It needs an external sign-in bridge such as `mcp-remote` |
| Provider sign-in | [`oauth-api.ts`](../../packages/websocket/src/oauth-api.ts) runs per-service flows, including a loopback listener and a paste-the-address fallback for Codex |
| Shared OAuth state | `oauth_pending_entries` holds in-flight authorizations in the database, because two replicas can serve the two halves of a sign-in |
| Generation ledger | `nodetool_predictions` and `nodetool_generation_attempts` record state, leases and provider request ids. Only fal uses the durable path |

### 2.2 What the services publish

Read on 2026-12-28 from unauthenticated discovery documents:

| | ElevenLabs | Kling |
|---|---|---|
| MCP URL | `https://api.elevenlabs.io/v1/mcp` | `https://kling.ai/mcp` |
| Issuer | `https://api.us.elevenlabs.io` | `https://kling.ai/auth` |
| Client registration | Client ID Metadata Document (CIMD). No registration endpoint | Dynamic registration (DCR). CIMD not advertised |
| PKCE | S256 | S256 |
| `iss` in the authorization response | Advertised | Not advertised |
| Scopes offered | 17, including `workspace_members_invite` and `group_members_manage` | `generation.create`, `generation.read`, `account.credit.read` |
| Revocation endpoint | Yes | Yes |

The ElevenLabs [hosted MCP page](https://elevenlabs.io/docs/eleven-api/resources/mcp-server)
adds three facts that shape this design. Generations use the credits of the
workspace chosen at sign-in. A retry starts and charges a new generation.
Result links expire about two hours after the client receives them.

**Not verified.** Neither service lists its tools without a token, and the
Kling guide page returned no readable content to an automated fetch. This
document does not name ElevenLabs tools or assume that its speech result is
immediate. Phase 0 captures those contracts before any mapping is written.

### 2.3 Findings that change the plan

**F1. Both registration methods are needed on day one.** ElevenLabs offers no
registration endpoint, so NodeTool must publish a client metadata document at a
public HTTPS URL. Kling does not advertise support for one.

**F2. The MCP SDK asks for every scope by default.** With no scope in the 401
challenge, the installed SDK requests all of `scopes_supported` and ignores
the client's configured scope. A run against a stub server confirmed this. For
ElevenLabs that means a consent screen asking to manage workspace members.
An explicit `scope` argument to `auth()` does limit the request.

**F3. The SDK does not check `iss`.** `finishAuth` accepts only the code. The
[MCP authorization specification](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)
requires clients to compare a present `iss` with the recorded issuer, and to
reject a missing one when the server advertises it. ElevenLabs advertises it,
so NodeTool must do this check in its own callback.

**F4. One dropped poll loses a paid Kling job.** Three behaviors combine.
Temporary tests against the current code reproduced the first two. The third
comes from reading it.

- A transport failure evicts the pooled connection. `ExternalMcpAccess.call`
  does not reopen it, so the next call fails with "not configured or enabled".
- The Kling poll loop has no tolerance for a failed `query_tasks` call.
- The result download is attempted once, against the
  [backend rule](../../packages/AGENTS.md#external-api-wrapper-nodes) to retry
  downloads of billed results.

**F5. A restart also loses the job.** The recovery worker, the acceptance hook
and the queue binding are written for `fal_ai`. A `kling_mcp` job records its
request id, but nothing polls it after a restart.

**F6. A server is trusted as Kling by its name.** The adapter looks for the
server id `kling_ai` and never checks the URL. Any server saved under that id
receives the user's prompts and reference media.

**F7. Account spending is invisible.** The storyboard cost line shows no price
for these models. The balance endpoint skips every provider that has no secret
key, so a connected Kling account shows no balance either.

**F8. The approval rule does not match the risk.** The image and video
capabilities are classified `write`, so they run without a prompt in `auto`
mode, and headless runs use `auto`. The issue asks for approval before
account-billed generation.

**F9. Provider identity is hardcoded in several places.** `kling_mcp` has
special cases in the [provider registry](../../packages/runtime/src/providers/provider-registry.ts)
and the [models router](../../packages/websocket/src/trpc/routers/models.ts).
A second service would double them.

## 3. Goals and non-goals

### Goals

1. A user connects either service in the browser, tests it, reconnects, and
   disconnects, on desktop and on a hosted server.
2. The connected tools work in the agent and in the Call MCP Tool node.
3. A connected service appears in the pickers only for tasks its account offers.
4. Each user action causes at most one submission. A known remote job survives
   a poll failure or a restart, and produces one asset on the right shot.
5. The account that pays is visible before the user generates.
6. Existing API-key providers, stdio servers and header-based servers do not change.
7. All automated tests run without a paid call.

### Non-goals

1. Turning an arbitrary MCP server into a provider from its tool names.
2. Several generation accounts for one service per user. The storage allows
   it later, and the picker does not offer it in this version.
3. A NodeTool workspace or team credential. Connections belong to one user.
4. Browser automation, cookie reuse, or copying another client's OAuth identity.
5. Converting service credits to money.
6. OAuth connections in the native apps and the lean server.

## 4. Assessment of the proposal

| Proposal | Decision | Reason |
|---|---|---|
| OAuth sign-in for remote MCP | Accept | Removes the bridge that Kling needs today |
| Separate "connected" from "can generate" | Accept | A connection grants tools. A profile grants picker entries |
| Any compatible service can be a provider | Limit to reviewed profiles | MCP defines no model catalog, upload or job contract |
| Discover models per account | Accept | Kling already publishes this through `who_am_i` |
| Read-only discovery | Accept | A profile names the tools it may call during discovery |
| Never switch accounts or fall back to a key | Accept | Provider ids stay separate. A missing connection is an error |
| Show unknown price as unknown | Accept | Credits are never shown as dollars |
| Credentials per user and workspace | Per user | The ElevenLabs workspace is fixed at sign-in and shown as the account label |
| Exactly one remote job | Weaken to at most one submission | If the reply to a submission is lost, no client can prove whether the job started without help from the service. See D6 |
| ElevenLabs as the immediate-result case | Verify first | The published page does not say that speech returns immediately |

## 5. Design

### 5.1 Overview

```text
Settings ── connect ──▶ OAuth flow ──▶ mcp_connections (encrypted tokens)
                                              │
                                        token source
                                              │
agent, Call MCP Tool ──▶ ExternalMcpAccess ──▶ McpClientPool ──▶ MCP server
                                 ▲
pickers, storyboard, nodes       │
  └▶ generation seam ──▶ McpGenerationProvider ──▶ service profile
        │ spend policy        (one class)          (kling, elevenlabs)
        ▼
  generation ledger ◀── recovery worker ──▶ profile.poll
```

The top half is useful alone and ships first.

### 5.2 D1. Connection configuration

Add an `auth` field to `McpHttpTransportSchema` in
[`mcp-server-config.ts`](../../packages/protocol/src/mcp-server-config.ts):

```ts
auth: z
  .discriminatedUnion("type", [
    z.object({ type: z.literal("headers") }),
    z.object({ type: z.literal("oauth"), scopes: z.array(z.string()).default([]) })
  ])
  .default({ type: "headers" })
```

Saved rows have no `auth` field and keep their behavior through the default.
Saving rejects `oauth` together with an `Authorization` header. Tokens never
enter this object, so exports and tRPC responses cannot contain them.

A preset is data in `packages/protocol`: service, display name, exact URL and
scopes. It carries no transport code. A user can also enter another OAuth
server by URL. Its consent requests the scopes from the server's challenge, or
shows the advertised list for the user to choose from. It never requests all
scopes silently.

The first ElevenLabs preset requests `text_to_speech` and `user_read`, plus
any scope that Phase 0 proves the mapped tools need.

### 5.3 D2. Sign-in flow

NodeTool starts and finishes the flow itself. It uses the SDK's `auth()` for
discovery, registration, PKCE and token exchange, with an explicit `scope`.

```mermaid
sequenceDiagram
    participant U as Browser
    participant N as NodeTool
    participant M as MCP server
    participant A as Authorization server
    U->>N: Connect (preset)
    N->>M: Unauthenticated request
    M-->>N: 401 with resource metadata URL
    N->>A: Read metadata, choose CIMD or DCR
    N->>N: Save state, verifier, issuer, resource, user (10 min)
    N-->>U: Authorization URL
    U->>A: Sign in, choose account, consent
    A-->>N: code, state, iss
    N->>N: Consume state once, check user and iss
    N->>A: Exchange code with verifier and resource
    A-->>N: Tokens
    N->>M: tools/list
    N-->>U: Connected, account and tools
```

Rules for the callback:

- Store pending state in the database, not in a `Map`. Consume it once.
- Check `state`, then `iss`, then `error`. The current
  [`LocalCallbackServer`](../../packages/runtime/src/providers/oauth/local-callback-server.ts)
  reads `error` first and drops `iss`. Extend it for this flow.
- Reject authorization server metadata whose `issuer` differs from the issuer
  used for discovery. Reject a server without S256.
- Bind stored client registrations and tokens to the issuer. If the server
  later names a different issuer, require a new sign-in.
- Build the redirect address from configuration, never from the `Host` header.

**Client identity.** Follow the order in the specification: pre-registered,
CIMD, then DCR.

| Host | Client document | Redirect |
|---|---|---|
| Desktop or local server | Static document on a NodeTool HTTPS domain, `application_type: native` | Loopback listener on a fixed port |
| Hosted, `NODETOOL_PUBLIC_URL` is HTTPS | Served by that server | `<public URL>/api/oauth/mcp/callback` |
| Shared server without public HTTPS | Same as desktop | The user pastes the address, as the Codex flow does |

The loopback port is fixed because support for variable ports is unconfirmed
at both services. The callback route joins the exact-path list in
[`public-routes.ts`](../../packages/websocket/src/lib/public-routes.ts).
Start, test and disconnect stay authenticated.

**Outbound requests.** Metadata, registration, token and revocation URLs come
from the remote server. All of them go through `safeFetch`, on local installs
too, unless the user typed a loopback MCP URL. Update the
[egress inventory](../url-egress-inventory.md) in the same change.

### 5.4 D3. Token storage and refresh

Add a table, `nodetool_mcp_connections`, with SQLite and Postgres schemas:

| Column group | Contents |
|---|---|
| Identity | `id`, `user_id`, `server_id`, unique on the last two |
| Binding | `resource`, `issuer`, `client_id`, encrypted client registration |
| Grant | granted scopes, encrypted access and refresh tokens, `expires_at` |
| Account | `account_ref` (stable service id), `account_label` |
| State | `connected`, `reconnect_required`, `revoked` |
| Consent | `generation_enabled`, `background_enabled`, both false by default |
| Concurrency | `row_version`, refresh lease owner and expiry |

`OAuthCredential` was considered. It has no issuer, client registration or
refresh lease, and its columns serve the existing sign-ins. The new table uses
the same encryption helpers and gets an entry in the
[personal data registry](../../packages/models/src/personal-data-registry.ts)
that withholds the encrypted columns from exports.

The pool receives a **token source**, not the SDK's `authProvider`. The source
adds the bearer token only when the request origin equals the resource origin.
On a 401 it refreshes and repeats the request once. That is safe for a paid
call because a 401 means the server refused it before running the tool. A 403
with `insufficient_scope` becomes "reconnect to grant access".

Refresh takes a lease through a conditional update on `row_version`. Other
processes wait for the new row. This matters because production runs two
replicas, and a service that rotates refresh tokens can treat a second use as
theft. An `invalid_grant` answer sets `reconnect_required`. A network error
does not.

Every token joins the pool's redaction set. Disconnect calls the revocation
endpoint, deletes the local tokens even if that call fails, tells the user
which of the two happened, and clears the provider cache.

### 5.5 D4. Service profiles

A profile is reviewed code that lives beside the other providers:

```ts
interface McpServiceProfile {
  readonly service: "kling" | "elevenlabs";
  readonly providerId: string;
  readonly displayName: string;
  /** Exact MCP URLs this profile accepts. */
  readonly resources: readonly string[];
  /** Tools it may call, and the arguments it sends to each. */
  readonly tools: Readonly<Record<string, McpToolRequirement>>;

  account(api: McpProfileApi): Promise<McpAccount>;
  catalog(api: McpProfileApi): Promise<McpCatalog>;
  /** Pure. Throws before any upload when the request does not fit. */
  plan(request: McpGenerationRequest, catalog: McpCatalog): McpPlan;
  submit(api: McpProfileApi, plan: McpPlan): Promise<McpSubmission>;
  poll(api: McpProfileApi, remoteId: string): Promise<McpObservation>;
}

type McpSubmission =
  | { kind: "complete"; outputs: McpOutput[] }
  | { kind: "job"; remoteId: string };
```

`McpSubmission` covers an immediate result and a delayed job, so the caller
does not need to know which one a service returns.

One class, `McpGenerationProvider extends BaseProvider`, implements the
provider methods for every profile. It owns input checks, uploads, the ledger
receipt, polling with tolerance for transient failures, and downloads.
Profiles own names, arguments and result shapes.

- **Matching.** A profile applies when the saved URL equals one of its
  `resources`. This closes F6. An existing stdio bridge named `kling_ai`
  matches only if its arguments contain the exact Kling URL.
- **Allowlist.** `McpProfileApi` can call only the tools in `tools`. Tools that
  administer, delete or publish are unreachable from a provider.
- **Drift.** Before offering models, compare each required tool with its live
  schema. A missing tool, a removed argument or a new required argument
  disables the provider with "This service changed. Update NodeTool." The
  tools stay available to the agent.
- **Unknown values.** A model or argument the profile does not recognize is
  left out of the picker. Nothing is guessed.
- **Registration.** Provider metadata gains
  `connection: { kind: "mcp", service }`. The registry and the models router
  read it in place of the `kling_mcp` comparisons (F9).

Catalogs are cached per user, connection, account and schema for ten minutes.
A failed lookup is not cached. Reconnecting, disconnecting or changing scopes
clears the entry.

### 5.6 D5. Identity in saved documents

Saved documents keep the current shape: provider id, model id and task. The
provider id is per service (`kling_mcp`, `elevenlabs_mcp`) and contains no
account or connection id, so it is safe in exports and shared projects.

- `kling_mcp` never resolves to `kling`, in either direction.
- A collaborator without the connection sees "Connect Kling to use this
  model", with a link to connect and a control to pick another model.
- A collaborator who has their own connection uses their own account. The
  picker names it before they generate.
- The ledger row stores the connection id and `account_ref` of each generation.

### 5.7 D6. Submission and recovery

Generalize the fal-only acceptance path in
[`lifecycle.ts`](../../packages/generation-services/src/lifecycle.ts) and the
recovery worker so a provider can declare that it has a durable queue. The
[`ProviderQueueAdapter`](../../packages/runtime/src/providers/provider-queue.ts)
interface already describes submit, bind, wait and cancel.

1. Validate with `plan`, then apply the spend policy (D7).
2. Upload references. A failed upload has not spent anything.
3. Write the accepted attempt, then `submitting`.
4. Call the generation tool once. Never retry it automatically.
5. Save the remote id before the first poll.
6. Poll with backoff until a terminal state.
7. Save outputs as assets, then attach them to the shot or clip.

| Failure | Behavior |
|---|---|
| Validation or upload fails | `failed`. Nothing was submitted |
| Service rejects the submission | `failed` with the service's reason |
| Reply to the submission is lost | `submission_unknown`. No retry. Look for the job if the service offers a history tool. Otherwise ask the user to check the service before trying again |
| A poll fails | Reopen the connection and continue |
| NodeTool restarts | The worker claims the attempt and polls the saved id |
| Token expires during a job | Refresh. If that fails, show "Reconnect to finish this take" and keep the attempt |
| User connected a different account | Recovery stops, because `account_ref` differs. The old job is not queried with the new account |
| Download fails | Retry the download only. If the link expired, poll again for a new link |
| User stops the wait | Local polling stops. Say that the job can still finish and use credits, unless the service confirms a cancel |

The MCP SDK applies a 60 second default timeout to a tool call. The profile
sets a timeout for submission tools from its Phase 0 measurements. A timeout
on a submission is a lost reply, not a failure.

### 5.8 D7. Cost display and approval

Each generation through a connection carries a spend notice:

```ts
interface AccountSpendNotice {
  service: string;
  accountLabel: string | null;
  requestCount: number;
  /** In the service's own unit. Null when the service does not say. */
  estimate: { amount: number; unit: string } | null;
  balance: { amount: number; unit: string } | null;
}
```

Credits are never added to dollar totals. The dialog shows the account, the
number of requests, the estimate or "Cost not published by Kling", and the
balance when known.

The policy runs in the generation seam, before dispatch, so every surface gets
the same rule:

| Surface | Rule |
|---|---|
| A person clicks Generate or confirms a render dialog | The click is the approval. The notice is visible beside it |
| Agent in chat, including `auto` mode | Asks. "Always allow" is saved for this connection under the key `mcp_generation:<server_id>` |
| Batch | One approval for the whole batch, with the total or an explicit unknown |
| Workflow started by a person | Run is the approval. The run screen names the account |
| Trigger, schedule or other unattended run | Refused unless the user enabled background generation for this connection |
| Sub-agents and sandbox code | Inherit the caller's gate |

This uses the escalation that already exists for calls that ask in `auto`
mode. See the [permission gate](../../packages/agents/docs/permission-gate.md#saved-tool-rules).

The Call MCP Tool node keeps its documented rule, where naming the tool on the
node is the author's approval. A user can therefore call a paid tool from an
unattended workflow through that node. Q3 asks whether presets should be
stricter.

### 5.9 D8. Media

- Validate format and size before upload, from bytes and not from a filename.
- Upload only to addresses returned by the service, through `safeFetch`, with
  redirects off.
- Download through the shared
  [result download](../../packages/runtime/src/providers/result-download.ts)
  helper, which bounds size and streams into assets. Add retries.
- Import results as soon as the job finishes, because links expire.
- When a service returns several variations, keep all of them as takes from
  one generation. Select the first. The user already paid for the rest.

### 5.10 D9. User interface

**Settings.** The external servers section shows Kling and ElevenLabs as
presets. A connected row shows the account, status and actions: **Test**,
**Reconnect**, **Disconnect**. Two switches follow: **Use for generation** and
**Allow in background runs**. The same rows appear in Models & Providers.

**Pickers.** API and account access appear as separate providers, for example
"Kling AI (API key)" and "Kling AI (your account)". A connection that needs
attention stays in the list with a reconnect action, so a user does not
mistake it for a missing feature.

**Text.** Say "account" and "sign in". Keep MCP, OAuth and scope out of the
picker and the storyboard.

## 6. Security and privacy

| Threat | Mitigation |
|---|---|
| A server posing as Kling | Exact URL match, issuer binding |
| Authorization response from another server | `state`, `iss` and PKCE checks before the code is sent |
| Callback completed for another user | State row names the user. The start and finish must match |
| Token sent to the wrong host | Origin check in the token source. `safeFetch` drops credentials across origins |
| Metadata or result URL pointing at a private address | `safeFetch` checks every hop |
| Excess permission | Preset scopes and a per-profile tool allowlist |
| Tool descriptions that instruct the agent | Descriptions are untrusted. Profiles do not use them. Approval applies to calls |
| Token in a log, export or error trace | Encrypted columns, redaction, and a test that searches the outputs for a known token |
| One user reaching another's connection | Every query filters on `user_id`. The user comes from the host, never from a graph |
| Surprise charges | D7, no automatic resubmission, background use off by default |

Prompts and selected media go to the service. The notice says so the first
time a user enables generation.

Before release, a maintainer should confirm that each service's terms allow a
third-party client to use plan credits this way. This document did not
establish that.

## 7. Testing

A fake service in the test tree provides an authorization server and an MCP
server. It can use CIMD or DCR, rotate refresh tokens, drop replies, change
schemas and expire links. It counts submissions.

| Acceptance criterion | Test |
|---|---|
| Connect, test, reconnect, remove | Full flow against the fake, for both registration methods, on two server instances sharing a database |
| Invalid authorization responses | Wrong `iss`, missing `iss` when advertised, reused state, another user's state. Each must fail before a token request |
| Least privilege | The authorization URL contains exactly the preset's scopes |
| Concurrent refresh | Two processes and an expired token produce one refresh call |
| Agent and node use | The same connection serves a belt tool and the Call MCP Tool node |
| Two users, different accounts | Each sees only their own models. Neither can reach the other's tools |
| Unsupported shot | Fails with zero uploads and zero submissions |
| Restart | Stop the worker after acceptance, after submission, after download and before attachment. Each case ends with at most one submission. Each case with a saved remote id ends with one attached asset |
| Lost reply | Ends in `submission_unknown` with one submission |
| Approval | Agent in `auto` asks. An unattended run is refused by default |
| Revocation | Models disappear. Earlier takes stay |
| Credential isolation | A known token is absent from workflow exports, logs, error traces and tool results |

Contract fixtures are redacted captures of `tools/list` and the read-only
account tools. A manual script refreshes them. It must refuse to call any tool
that a profile marks as spending. Paid checks are manual and need the account
owner's approval each time.

Following [Harness-First](../HARNESS_FIRST.md), add `nodetool mcp connections
list|connect|test|disconnect` with `--json`, and register the surface with the
fake-service suite as its selfcheck. The tRPC procedures stay withheld from
sandbox code, as the rest of the `externalMcp` router is.

## 8. Alternatives considered

| Option | Why not |
|---|---|
| Keep requiring `mcp-remote` | Hosted deployments refuse stdio, and tokens sit outside NodeTool's encryption and disconnect controls |
| Give the SDK's `authProvider` to the transport | A 401 in a background run could start registration or a browser sign-in. It also gives no control over refresh across replicas |
| Infer providers from tool names and schemas | A schema does not say which call spends, which output is the result, or when a job is final. A wrong guess costs the user money |
| Descriptions published by each server | No shared format exists, so NodeTool would design a standard from one example. A server could also declare a paid tool to be free. Revisit after two profiles, and keep the review step |
| One provider id per connection | Connection ids are private to a user, so saved projects would not open for anyone else |
| Build each service as a separate provider | Repeats uploads, polling, recovery and approval in each one |

## 9. Implementation plan

Each task is one pull request. The mandatory checks in the
[repository rules](https://github.com/nodetool-ai/nodetool/blob/main/AGENTS.md#mandatory-post-change-verification)
apply to all of them.

### Phase 0: contracts

**T0. Capture service contracts.** Needs a maintainer with both accounts.
- Record `tools/list`, account lookups, job and error shapes, with private
  values removed. Spend nothing.
- Confirm that ElevenLabs accepts the client document, that Kling accepts
  registration with a loopback redirect, and whether refresh tokens rotate.
- Check both services' terms for third-party clients.
- **Exit:** fixtures and a contract note are committed. If a service refuses
  the client, stop its profile and report that in the issue.

### Phase 1: repair the current Kling path

**T1. Keep polling after a dropped connection.** Depends on nothing.
- `packages/websocket/src/external-mcp.ts`, `external-mcp-tools.ts`,
  `kling-mcp-provider.ts`.
- Reopen an evicted server on the next call. Tolerate transient failures of
  read-only polls. Never repeat a submission.
- Retry the result download through the shared helper.
- Require the Kling URL in addition to the server id.
- **Exit:** a test that drops one poll fails on `main` and passes here, with
  one submission counted.

### Phase 2: OAuth connections

**T2. Schema and storage.** Depends on nothing.
- The `auth` field, presets, connection table for both databases, migration,
  personal data entry and refresh lease.

**T3. Sign-in flow.** Depends on T2.
- Client documents, start, callback, paste completion, test and disconnect.
  `iss` and scope checks. The fake service.

**T4. Token source in the pool.** Depends on T2.
- Bearer injection, refresh, retry after 401, reconnect state, redaction.

**T5. Settings, CLI and docs.** Depends on T3 and T4.
- Preset cards, connection states, translated strings, `nodetool mcp
  connections`, `docs/mcp-server.md`, `docs/providers.md`.
- **Exit:** a user connects either service and calls a tool from the agent and
  from a node. No bridge is involved.

### Phase 3: profiles

**T6. Profile contract and Kling port.** Depends on T0, T1 and T4.
- `McpGenerationProvider`, tool allowlist, drift check, provider metadata.
  Remove the `kling_mcp` special cases. Saved projects keep working.
- Existing Kling servers keep **Use for generation** on, because their models
  are already in the picker.

**T7. Account notice and spend policy.** Depends on T6.
- Notice, balance through the credit surface, approval in the generation seam,
  background switch, picker labels.
- **Exit:** the surface table in 5.8 is covered by tests.

### Phase 4: durable jobs

**T8. Open the durable path to other providers.** Depends on T6.
- Replace the `fal_ai` comparisons in the lifecycle, worker and media handler
  with a declared queue adapter. The existing fal tests pass unchanged.

**T9. Kling recovery.** Depends on T7 and T8.
- Bind, poll and resume by saved id and account. Storyboard and timeline
  attachment use the existing attachers.
- **Exit:** the restart tests in section 7 pass. Only now does the background
  switch become available.

### Phase 5: second service

**T10. ElevenLabs profile.** Depends on T0, T7 and T8.
- Speech first. Add image or video only if T0 shows a usable contract.
- Change the profile interface where this service does not fit it, then write
  down what the two share.

### Order

| Task | Depends on | Can run beside |
|---|---|---|
| T0 | none | T1, T2 |
| T1 | none | T0, T2 to T5 |
| T2 | none | T0, T1 |
| T3, T4 | T2 | each other, T1 |
| T5 | T3, T4 | T6 |
| T6 | T0, T1, T4 | T5 |
| T7, T8 | T6 | each other |
| T9 | T7, T8 | T10 |
| T10 | T0, T7, T8 | T9 |

T1 is worth merging whatever happens to the rest. Phase 2 is a useful release
by itself. The approval rule (T7) must reach users no later than account sign-in
is promoted for generation.

### Rollout

A preset appears in Settings only after its T0 checks pass, so an unfinished
service is not offered. To roll back, remove the preset. Saved connections
can still be disconnected. A profile can be turned off separately, which
removes its models and leaves the tools connected.

## 10. Risks

| Risk | Response |
|---|---|
| **R1.** A service blocks unknown clients | T0 tests this before the build. Ask the service to approve NodeTool |
| **R2.** A tool changes without notice | The drift check turns the provider off instead of sending a wrong paid request |
| **R3.** Generalizing the fal path breaks fal | T8 changes no behavior and keeps the existing tests |
| **R4.** Two processes refresh one token | Database lease, tested with rotation |
| **R5.** A crash after rotation and before saving loses the token | The connection becomes `reconnect_required`. Jobs keep their ids and resume after sign-in |
| **R6.** Two profiles are too few to define a public format | The interface stays internal |

## 11. Open questions

| Question | Recommendation |
|---|---|
| **Q1.** Which domain hosts the desktop client document? | A path on `nodetool.ai` that never moves. The URL is the client's identity |
| **Q2.** Offer Kling and ElevenLabs sign-in on NodeTool Cloud at launch? | Start with desktop and self-hosted. Add Cloud after the terms check |
| **Q3.** Should Call MCP Tool also respect the background switch for preset services? | Yes for tools that a profile marks as spending. It changes a documented rule, so it needs a decision |
| **Q4.** Should an agent be able to use "Always allow" for account spending? | Yes, per connection, and never for unattended runs |
| **Q5.** Who supplies accounts for T0? | A maintainer. Contributor accounts must not appear in fixtures |
