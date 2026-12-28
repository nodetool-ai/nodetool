# Self-hosted collaborative studio: technical design

| | |
| --- | --- |
| **Status** | Draft for review. Nothing here is implemented. |
| **Author** | Claude, at the request of georgi |
| **Issue** | [#8416](https://github.com/nodetool-ai/nodetool/issues/8416) |
| **Last updated** | 2026-12-28 |
| **Code read at** | `209b2316` |
| **Builds on** | [Native cloud sync PRD](native-cloud-sync/prd.md) and [technical design](native-cloud-sync/technical-design.md), [Multiplayer design](../multiplayer-design.md), [Document synchronization](../document-sync.md) |

## 1. Summary

A small film studio wants one shared project on its own server. Each person uses their own desktop app and their own account.

Most of the parts exist: SSO, desktop sign-in, per-document sharing, staged project transfer, access checks at commit time and R2 storage. They do not yet add up to a shared project. Projects have one owner and no members, transfer carries two of the seven shareable document kinds, and one uploaded file is one HTTP request of at most 512 MiB.

This design proposes four pieces of work, in this order:

1. **A studio deployment profile.** PostgreSQL, SSO, R2 and TLS in one Compose file that refuses to start without a login. Private networking is the recommended transport.
2. **Transfers that survive a weak connection.** Files move in 32 MiB parts, and scripts and storyboards join the transfer.
3. **Project membership.** Phase 4 of the native cloud sync design, extended with rules for who owns what a member creates.
4. **Review and assignment.** Approvals are tied to an exact revision and stored outside the document.

It adds no sync protocol, no CRDT work and no dependency on Cloudflare. Running jobs on team members' computers (phase 3 of the issue) is deferred to its own design, with entry conditions in [section 5.6](#56-distributed-execution-deferred).

## 2. Context

### 2.1 What the issue asks for

Issue #8416 has three phases: a reference deployment with Cloudflare Mesh, Tunnel or Access and R2, a shared production workspace, and optional execution on team devices. It asks to build on the existing sync, sharing and authentication, and to keep Cloudflare optional. This design agrees with both constraints.

### 2.2 What exists

| Need | Status | Evidence |
| --- | --- | --- |
| Individual accounts | Exists | SSO and Supabase modes, admin page, account disabling, per-person quotas and permissions. [Authentication](../authentication.md) |
| Desktop sign-in to a self-hosted server | Exists | Browser OAuth with PKCE, 15-minute access tokens, revocable device sessions. [`cloudAccount.ts`](../../electron/src/cloudAccount.ts) |
| Editing server documents from the desktop app | Exists | The cloud window opens workflows, timelines, scripts, storyboards, sketches, apps and JS scripts, with drafts kept on the local computer |
| Publish and Synchronize | Exists, for the owner | Staged transfer with one atomic commit, idempotent attempts and a review sheet. [`cloud-transfer.ts`](../../packages/project-services/src/cloud-transfer.ts) |
| No write after access is revoked | Exists | Access epochs are locked in the transaction that writes. [`access-epoch.ts`](../../packages/models/src/access-epoch.ts), [`save.ts`](../../packages/document-services/src/save.ts) |
| Retrying a save without a duplicate | Exists | Mutation ids. [Saves on the server](../document-sync.md#saves-on-the-server) |
| Change events to collaborators | Exists, per document | [`resource-change-fanout.ts`](../../packages/websocket/src/lib/resource-change-fanout.ts) |
| Private asset bytes on R2 | Exists | [Storage](../storage.md) |
| Project members | Missing | No table and no access rule. Designed as WP4.1 of native cloud sync |
| Review status, assignment, presence of people | Missing | No schema, route or UI found. The creative canvas shows presence for agents only |

### 2.3 Findings that change the plan

Each finding was read in the code named. None was reproduced by running a server.

| Code | Finding | Consequence |
| --- | --- | --- |
| F1 | Transfer commit refuses any database other than PostgreSQL with `NEEDS_POSTGRES`. `openTransfer` and `stageTransferFile` do not check. The reference Compose file uses SQLite. | On the documented default setup, Publish uploads every file and then fails. The studio profile must use PostgreSQL, and `open` must refuse early. |
| F2 | `transferDocumentKind` is `["workflow", "timeline"]`. | Scripts, storyboards, sketches, apps and JS scripts do not travel with Publish or Synchronize. The writer and storyboard artist in the issue's example cannot work in a linked local copy. |
| F3 | `openTransfer` requires `project.user_id === userId`. | Only the owner can synchronize, even when every document is shared. |
| F4 | One file is one `PUT`, buffered whole in server memory, limited to 512 MiB ([`transfers.ts`](../../packages/websocket/src/routes/transfers.ts)). The client restarts a failed file from byte 0. | A 400 MB clip on an unstable connection may never finish. Files above 512 MiB cannot be sent at all. Resume works between files, not within one. |
| F5 | Cloudflare's proxy limits a request body to 100 MB on Free and Pro and 200 MB on Business ([Error 413](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/4xx-client-error/error-413/)). | With F4, Publish through a proxied hostname fails for any larger file. |
| F6 | The desktop app sends no Cloudflare Access credential and never follows a redirect. Access answers clients without a session with a 302 to its login page ([Managed OAuth](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/)). | An Access application in front of the server blocks the desktop app's token, API and WebSocket calls. The app reports this as offline. |
| F7 | Presigned download URLs last 7 days ([`storage-config.ts`](../../packages/config/src/storage-config.ts)), and the URL builder reuses one for up to half that time. | A removed member can keep fetching a file with a saved URL for up to 7 days. This conflicts with the issue's revocation criterion. |
| F8 | Creating a timeline, storyboard, sketch, app or JS script stores the caller's `projectId` without checking who owns the project. Scripts and workflows check it ([`lifecycle.ts`](../../packages/document-services/src/lifecycle.ts)). The asset upload preparation also stores it unchecked. | Harmless today, because project listings filter by the row's owner. Once a project grant gives access through `project_id`, a stranger could plant a document in someone's project. It must be fixed before membership ships. |
| F9 | Access is decided in more than one place. `effectiveAccess` combines grants ([`access.ts`](../../packages/document-services/src/access.ts)). Saves use `hasDocumentRole`, which reads document grants directly, and workflow saves read workflow grants on their own ([`document-kinds.ts`](../../packages/document-services/src/document-kinds.ts)). | A project grant added to only one of them would let a member open a document and then refuse their save, or the reverse. |
| F10 | The desktop app reads its server from the `NODETOOL_CLOUD_SERVER` environment variable. No setting exists. | "Join with a URL" means editing the environment of a packaged app, which is not workable for an animator. |
| F11 | An SSO user id is a hash of the issuer and the `sub` claim ([Authentication](../authentication.md#users-sessions-and-admins)). Cloudflare Access puts the application's client id in the issuer URL ([Generic OIDC](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/saas-apps/generic-oidc-saas/)). | Recreating the Access application gives every person a new, empty account. The guide must warn about this. |

F1, F8 and F10 are worth fixing whether or not the rest of this design is accepted.

## 3. Goals and non-goals

### Goals

| Code | Goal |
| --- | --- |
| G1 | An administrator with a domain and a Linux host brings up a studio server from one Compose file and one guide. Starting it without a login configured fails. |
| G2 | A teammate joins by entering a server address in the desktop app and signing in as themselves. |
| G3 | The owner gives a person access to a whole project, or to single documents, with one invitation. |
| G4 | A member works online on the server copy, or in a linked local copy that they synchronize explicitly. |
| G5 | An interrupted upload continues from the last completed part. Retrying never commits a change twice. |
| G6 | Removing a person stops their reads and writes. The bound for each path is stated and tested. |
| G7 | A reviewer can approve or return an exact revision without being able to edit it. |
| G8 | Every deployment without Cloudflare keeps working, with any supported S3-compatible service or local disk. |

### Non-goals

- **Live co-editing of one document.** It stays with the CRDT phases of native cloud sync and the multiplayer design.
- **Background synchronization of linked projects.** Synchronize stays an explicit action, as the PRD decides.
- **Organizations, billing and shared provider plans.**
- **A task manager.** There are no due dates, dependencies or boards.
- **Peer-to-peer sync, SQLite replication, or a Workers or Durable Objects backend.**
- **Comments and annotations.** A review carries one note.

## 4. Overview

```text
 Writer's computer          Editor's computer          Reviewer
 ┌───────────────────┐      ┌───────────────────┐      ┌──────────┐
 │ Desktop app       │      │ Desktop app       │      │ Browser  │
 │  local project    │      │  cloud window     │      │          │
 │  local server     │      │                   │      │          │
 └────────┬──────────┘      └────────┬──────────┘      └────┬─────┘
          │ Synchronize              │ save, /ws            │
          └──────────── HTTPS over the chosen transport ────┘
                private network (profile A)  or  Tunnel (profile B)
                                  │
                 ┌────────────────▼─────────────────┐
                 │ Studio host                      │
                 │  NodeTool server, SSO mode       │
                 │   accounts · grants · reviews    │
                 │   transfers · change events      │
                 │  PostgreSQL (metadata)           │
                 └────────────────┬─────────────────┘
                                  │ S3 API, server credentials
                 ┌────────────────▼─────────────────┐
                 │ R2 or S3: asset bucket (private) │
                 │           temp bucket            │
                 └──────────────────────────────────┘
```

Three rules hold throughout:

1. **The server is the only authority.** Transport and Cloudflare policies decide who can reach it. NodeTool decides who a person is and what they may do.
2. **A project has one owner, and the owner owns every row in it.** Members act on the owner's rows through a grant. This keeps folders, transfers, storage accounting and deletion as they are.
3. **Collaboration records live outside documents.** Grants, reviews and assignments are server rows. A document save cannot change them, and a transfer does not carry them.

## 5. Detailed design

### 5.1 Studio deployment profile

New file `docker-compose.studio.yml`, plus a guide at `docs/self-hosted-studio.md`.

| Setting | Value | Reason |
| --- | --- | --- |
| Database | `postgres` service, `DATABASE_URL` | F1 |
| Authentication | `OIDC_ISSUER`, `OIDC_CLIENT_ID` and `NODETOOL_PUBLIC_URL` written as `${VAR:?message}` | Compose stops with the message when one is missing, so the server cannot start in Local mode by accident |
| Local trust | `NODETOOL_TRUST_LOCAL_NETWORKS` empty, `NODETOOL_TRUST_LOCALHOST=false` | A Tunnel connector on the host connects from loopback or the Docker bridge |
| Storage | `NODETOOL_STORAGE_BACKEND=s3`, `S3_ENDPOINT`, `S3_REGION=auto`, two buckets | R2. The server already requires `If-None-Match` support, which [R2 has](https://developers.cloudflare.com/r2/api/s3/api/) |
| Secrets | `SECRETS_MASTER_KEY` required | Losing it makes stored provider keys unreadable |
| TLS | `TLS_CERT` and `TLS_KEY`, or a reverse proxy | Desktop sign-in accepts only an `https` origin |
| Client address | `NODETOOL_TRUSTED_PROXIES` and `NODETOOL_RATE_LIMIT_TRUST_PROXY=1`, profile B only | Without them the server sees every client as the connector, so they share one rate-limit bucket |

Supabase mode works as an alternative. The profile uses SSO because inviting a person by name needs the SSO user directory.

#### Transport profiles

| | A. Private network (recommended) | B. Public hostname through Tunnel |
| --- | --- | --- |
| Path | Cloudflare One client to a Mesh node on the server | Browser or app to the Cloudflare edge, then `cloudflared` |
| Desktop app | Works, given a trusted certificate | Works **without** an Access application in front (F6) |
| Browser | Needs the client installed | Works, with or without Access |
| Request size limit | None documented | 100 MB on Free and Pro (F5) |
| Reachable by strangers | No | Yes. NodeTool's own login is the gate |
| Caveats | Mesh is [in beta](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-mesh/platform/) | Needs section 5.3 for files above the limit |

Tailscale, WireGuard or a LAN fit profile A without change. NodeTool sees an HTTPS origin in every case.

**Certificates in profile A.** The studio points a name in its own domain at the Mesh address (`100.96.0.0/12` by default) and gets a public certificate through a DNS-01 challenge. No inbound port opens. A private CA is possible through `NODETOOL_EXTRA_CA_CERTS`, which covers the desktop app's Node connections. Requests through Chromium's network stack use the operating system's trust store, so the CA must be installed there too. The same applies if the studio turns on Gateway TLS inspection.

Mesh traffic is [relayed through Cloudflare](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-mesh/concepts/). TLS ends at the studio server, so Cloudflare does not see content unless TLS inspection is on.

**Cloudflare as the identity provider.** A studio without an identity provider can register NodeTool as an OIDC application in Cloudflare Access. This is separate from placing Access in front of the server, and the desktop app supports it, because sign-in runs in the system browser. The guide states three limits:

- Never delete and recreate the Access application (F11).
- Restrict people with Access policies or `OIDC_ALLOWED_GROUPS`. `OIDC_ALLOWED_DOMAINS` needs `email_verified: true`, and Cloudflare's page does not list that claim.
- Removing a person in Access stops new sign-ins only. An administrator must also disable the account in NodeTool.

**Access in front of the server** is supported for browser-only use. When an Access session expires, API calls fail as CORS errors, and the person has to reload the page. Desktop support is open question Q1.

#### Joining from the desktop app

Settings gains **Server address** under Cloud account, stored in the desktop app's `settings.yaml`.

- `NODETOOL_CLOUD_SERVER` takes precedence and shows the field as read-only. The managed policy's list of allowed servers still applies.
- The main process checks the value with `canonicalHttpsOrigin`, then reads `GET /api/sync/capabilities` before it saves. That route already answers without a login.
- A change runs the existing sign-out dialog for waiting drafts, then restarts the account helper with the new `--server` value.
- One server is active at a time, as today. Local drafts are already stored per server and account.

The native apps read the same variable and need the same setting (ST1.5).

#### Capability reporting

`sync.capabilities` gains a `transfer` entry with `available`, `document_kinds`, `part_size` and `max_file_bytes`. On SQLite, `available` is false, and `transfers.open` answers `NEEDS_POSTGRES` before any upload. The review sheet then says that the server needs PostgreSQL.

### 5.2 Private media and revocation

The proposal is a server setting, `NODETOOL_SIGNED_URL_TTL_SECONDS`, from 300 to 604800. The default stays at 7 days. The studio profile sets 3600. The URL builder keeps reusing a URL for half its lifetime, so a fresh response always carries at least 30 minutes in the studio profile.

A client that receives 403 for a media URL asks for the asset again once and retries. A player paused past the lifetime needs this path.

| Path | Bound after a person is removed |
| --- | --- |
| Save, transfer commit | Immediate. The commit checks access under a lock |
| New document or asset read | Next request |
| Change events for the document | Next event after the grant change is delivered |
| Media URL already issued | The configured lifetime: 1 hour in the studio profile |
| Files already downloaded | Never. The share dialog must say so |

Streaming all media through the server would make revocation immediate. It was rejected as the default because every playback would then use the studio's uplink. A studio that needs it can use the local disk backend, which serves files through authenticated routes.

### 5.3 Transfers over weak connections

#### File parts

```text
POST /api/transfers/:id/files/:hash/parts        → { part_size, received: number[] }
PUT  /api/transfers/:id/files/:hash/parts/:n     body: one part, header: part SHA-256
POST /api/transfers/:id/files/:hash/complete     → stored | already_present
```

| Rule | Detail |
| --- | --- |
| Part size | 32 MiB, chosen by the server. It is below Cloudflare's 100 MB limit and above the [R2 minimum](https://developers.cloudflare.com/r2/objects/upload-objects/) of 5 MiB. All parts but the last have the same size, as R2 requires. |
| Resume | The first call is idempotent and lists the parts the server holds. After a restart the client sends only the others. |
| Part identity | A repeated part with the same hash is acknowledged. A different hash replaces the part until `complete` runs. |
| Whole-file check | `complete` streams the assembled object through SHA-256 and compares it with the manifest. R2 supports only a composite SHA-256 for multipart objects, so its own checksum cannot replace this read. A mismatch deletes the object and answers `HASH_MISMATCH`. |
| Visibility | The object is assembled under a staging key and copied to `blobs/<hash>` after the check. Nothing is readable before the transfer commits, as today. |
| Limits | The file must be listed in the open transfer's manifest, and the total must fit the storage allowance, both checked before the first part. |
| Largest file | 5 GiB. That is R2's limit for one PUT, and this design does not raise the single-request copy above it. |
| Cleanup | The daily job removes parts older than 7 days. R2 aborts incomplete multipart uploads after the same period by default. |

`StorageAdapter` gains an optional multipart group: `begin`, `putPart`, `listParts`, `complete`, `abort`. The S3 adapter maps it to the S3 operations. The file adapter writes parts at offsets in a temporary file. An adapter without the group keeps the single `PUT`, and the capability reports no `part_size`. A client that does not know parts also keeps the single `PUT`.

State lives in one table, `transfer_file_parts` (transfer id, file hash, part number, part hash, size, storage tag), so a server restart loses nothing.

Downloads get the same property from HTTP. `GET /api/receive/:setId/files/:hash` accepts `Range`, and the client appends to its staged file and checks the whole hash at the end. Revision sets are immutable, so the bytes cannot change between ranges.

Direct uploads from the client to R2 with presigned part URLs are left for later. They would spare a studio's uplink, but the server must still read each file to verify its hash, and they work on S3 backends only. The part protocol leaves room for them, because the first call can return URLs.

#### More document kinds

`TRANSFER_DOCUMENT_KINDS` gains handlers in this order: script, storyboard, sketch, JS script, app. They travel as whole documents, which is what the PRD's capability matrix specifies until its phase 5.

- **Conflicts.** When both sides changed, the person chooses, as for workflows today.
- **History.** Scripts, storyboards and apps have no version table. Before a replace, the server keeps the old revision as a recovery copy, as the PRD requires. The `recovery_copies` table exists, has document columns and keeps a row for 30 days. Transfers write only files to it today. Without it, "never silently lost" does not hold for these kinds.
- **Links.** A storyboard names its script by id. Published documents keep their ids, so links survive. When an id is already taken on the server, the id map must rewrite references across all documents of the transfer. That map is not built yet and is part of this work.
- **Order.** Script and storyboard ship in one release. A storyboard published without its script would show a missing link.

Text documents and games are not shareable kinds and stay out of scope. A Markdown document still travels as a workspace file.

#### Proxies

Fetching lower-resolution proxies first is deferred. The server already stores thumbnails and video previews outside the project folder. A receive that commits with originals still missing would need a new project state and rules for rendering with a proxy. It should be designed after transfer volumes are measured.

### 5.4 Project membership

This section adopts WP4.1 of the [native cloud sync design](native-cloud-sync/technical-design.md#phase-4-design-project-sharing-and-delivery) and adds what a team needs beyond viewing.

#### Roles

| Capability | Owner | Contributor | Reviewer | Viewer |
| --- | --- | --- | --- | --- |
| Stored as | `projects.user_id` | `editor` | `viewer` with history and review on | `viewer` |
| Read documents and their media | Yes | Yes | Yes | Yes |
| Read version history | Yes | Yes | Yes | Option |
| Create and edit documents, upload assets | Yes | Yes | No | No |
| Decide a review | Yes | Yes, except on their own submission | Yes | No |
| Synchronize a linked copy | Yes | Yes | Receive only | Receive only, with the download option |
| Delete, move between projects, invite, change roles | Yes | No | No | No |

Reviewer is a preset, not a fourth role. The three roles are ranked in several places, and a role that is neither above nor below `editor` does not fit a ranking. The review right is a grant option, `allow_review`, beside `allow_history`, `allow_download` and `allow_duplicate`.

#### Data model

```text
project_collaborators  id, project_id, user_id, role, invited_by, share_id?,
                       allow_history, allow_download, allow_duplicate,
                       allow_review, created_at
project_shares         id, project_id, token, role, options…, created_by,
                       created_at, disabled_at?
```

The columns match the document tables. Both schemas get a versioned migration. `allow_review` is also added to the document and workflow grant tables. Documents, assets and workflows gain a nullable `created_by`.

#### Access rule

`grantsOn` adds the person's grants on the document's project to the set that `combineGrants` already reduces. The highest role wins, and a document grant can raise a role but never lower one.

Three conditions come with it:

1. **Same owner.** A project grant counts only when the document and the project have the same `user_id`. This makes rows planted through F8 inert, including rows stored before the fix.
2. **One decision function.** `hasDocumentRole` and the workflow save check become wrappers around `effectiveAccess` without its public grant (F9). A lint rule refuses direct reads of the grant tables outside `access.ts`.
3. **Epochs.** Changing a project grant increments the project's access epoch. Saves and transfers already lock that row, so revocation needs no new mechanism.

Access limited to part of a project uses document grants without a project grant. That exists today and answers the issue's "only the work they need". Deny rules inside a project grant are not proposed.

#### Who owns what a member creates

A document that a contributor creates in a shared project gets `user_id` of the project owner and `created_by` of the contributor. Uploaded files follow the same rule and land in the project's folder.

| Alternative | Why not |
| --- | --- |
| The contributor owns the row, and grants give the others access | Project listing, folder resolution, the folder lock, transfer and storage accounting all key on one owner. Each would need a second path. When a contributor leaves, their shots leave with them. |
| Team or organization ownership | It is the right model once a studio has several owners. It replaces `user_id` semantics everywhere and is a project of its own. The rule here does not block it. |

Three effects follow:

- Create and upload call `requireProjectRole(userId, projectId, "editor")` for every kind and store the owner it returns. This also closes F8.
- A file that a contributor attaches from their own library is copied into the project's `Imported/` directory. Today a save accepts the reference, and the file stays in the contributor's library, where deleting it breaks the shared document. [`copy-asset-to-project.ts`](../../packages/asset-services/src/copy-asset-to-project.ts) does the copy already.
- Storage counts against the owner. The upload dialog says so, and deleting stays with the owner.

#### Transfers by members

- `openTransfer` accepts an owner or a contributor. Commit already checks a role per operation and keeps delete and move for the owner.
- First publication creates the project and stays with the person who will own it.
- **Download linked copy** gives a contributor a local project linked to the shared one. Bases, conflicts and the review sheet work as for the owner.
- Workspace files that no document refers to stay with the owner, as rule RW1 says.

#### Read paths

Project grants reach every read of a document, and one missed path is a privacy fault. Three guards cover this:

- An enumeration test calls every document and asset procedure and route as a contributor, reviewer, viewer and stranger (TC52 of the sync design).
- `loadProjectDocuments`, `Project.findOwned` and folder resolution take the caller and resolve the owner through one function, `resolveProjectAccess`.
- Event delivery adds project members to a document's recipients, and a change of project grants clears that cache.

Conversations, provider keys and the owner's other projects are never in scope of a project grant.

#### Runs and cost

A member's run uses the member's own provider keys, or the server's keys within the member's quota, as today. A project grant never lends the owner's saved keys. Personal subscription connections (#8414, #8415) stay personal. Synchronizing starts no generation.

### 5.5 Review and assignment

#### Reviews

```text
document_reviews   id, project_id, document_kind, document_id,
                   revision_hash, revision_blob, state,
                   submitted_by, submitted_at,
                   decided_by?, decided_at?, note?, superseded_at?
```

```text
draft ──submit──▶ ready_for_review ──approve──────────▶ approved
                        │                                  │
                        └──request changes──▶ changes_requested
                                                   │       │
                  a new submission supersedes ◀────┴───────┘
```

| Rule | Detail |
| --- | --- |
| No row means `draft` | Existing documents need no migration |
| An approval names a revision | `revision_hash` is the identity hash that transfers use. When the content hash differs later, the status reads **Approved, changed since**. An edit never carries an approval forward. |
| The revision stays readable | Submitting stores the revision's payload as a blob of the project, which cleanup keeps while the review row exists. Recovery copies do not fit, because they expire after 30 days, and three kinds have no version table. The reviewer can open what they approved. |
| A decision names the hash the reviewer saw | A decision on a submission that was superseded meanwhile answers `ALREADY_EXISTS`, the conflict code that saves use |
| A submitter cannot approve their own submission | The owner can, so a one-person project is not stuck |
| Review does not lock editing | Work continues after submission. The label shows that it did. |

Approval covers a document, not a shot. Selected takes stay where they are, in the storyboard and timeline. Because the approval covers the whole revision, it also fixes which takes were selected.

A review cannot be stored in the document, because a reviewer has no write access, and because restoring an old version would restore an old approval with it.

#### Assignment

`document_assignments` holds project, kind, document id, an optional entity id (a shot or a script section), assignee, assigner and creation time. An assignment **grants nothing**. The dialog offers to add access when the assignee has none. An assignment to a shot that was deleted shows as "Shot deleted" and is not an error.

#### Activity and presence

- **Activity.** `document_activity` already records renames, moves and erased files. It gains `review_submitted`, `review_decided`, `assigned` and `created`. A project feed reads it and returns only rows for documents the caller can open.
- **Presence.** The first version answers "who has this open". The client sends the open document on the existing WebSocket, and the server keeps it in memory with a 60-second expiry. It has no cursors. The native sync PRD lists presence as a candidate, so this is a product decision (D4). It can be dropped without affecting the rest.

#### API

```text
projects.members.list | invite | setRole | remove | createLink | revokeLink
reviews.submit | decide | get | listForProject
assignments.set | remove | listForProject
projects.activity
```

All are tRPC procedures with Zod schemas in `packages/protocol`. Resource ids follow the [resource ID principles](../../AGENTS.md#resource-id-principles). An agent acts with the rights of the person who invoked it. `reviews.decide` is not offered to agents in the first version, because an approval should be a person's act.

### 5.6 Distributed execution (deferred)

The existing worker model does not transfer to team computers. A worker is a rented machine that the server connects **to**, through `worker_instances.ws_url`. A team computer would have to accept inbound connections, which the issue rules out.

A later design would start from these points:

- The device dials out over its authenticated WebSocket and offers named capabilities. It is off by default.
- The device's owner allows specific people and node types. Code nodes and arbitrary graphs are refused.
- Each job is leased with a fencing token, so a device that returns after its lease expired cannot commit a second result.
- Outputs return through the part upload of section 5.3.
- Provider keys never move in either direction.

Entry conditions: phases 1 and 2 have shipped, at least one studio has asked for it with a concrete workload, and the threat model for running a colleague's job has its own security review.

## 6. Alternatives considered

| Alternative | Verdict |
| --- | --- |
| **Shared folder or folder sync.** Workflow and timeline files already live in the project folder. | Rejected. Scripts, storyboards, sketches and grants are database rows, and the folder lock covers one process. Two computers would overwrite each other without a conflict. |
| **Everyone uses one browser session on the server.** | Rejected. It loses identity, revocation and per-person budgets. |
| **Online only, no linked copies.** Members use the cloud window and never synchronize. | Partly adopted. It is what works first, because the cloud window opens all seven kinds. It does not serve people with intermittent connections, so section 5.3 follows. |
| **Durable Objects or a hosted CRDT service.** | Rejected. It makes Cloudflare mandatory and adds a second authority beside the server. |
| **Require Cloudflare Access for all clients.** | Rejected for now (F6). It needs credentials in three native clients and protects a login that already exists. |
| **SQLite support for transfer commit.** | Rejected for this work. The commit writes files and notifies observers inside its transaction, which a SQLite transaction must not wait on. PostgreSQL is one Compose service. |
| **Wait for CRDT documents.** | Rejected. Different people editing different documents need none of it. |

## 7. Cross-cutting concerns

### Security

| Threat | Mitigation |
| --- | --- |
| The server starts in Local mode behind a tunnel, and every visitor is the administrator | Required variables in the Compose file, local trust off, and a smoke test that an unauthenticated call answers 401 |
| A stranger plants a document in a shared project | Project role check on create and upload, and the same-owner condition |
| A removed member keeps a media URL | Short lifetime in the studio profile, with the remaining window documented |
| A contributor reaches the owner's other files by referencing an id | The existing attach rule refuses with `FILE_NOT_READABLE` |
| A member's upload fills the owner's storage | The allowance is checked before the first part |
| Bucket credentials leak through a client | Clients never receive them. Presigned URLs name one object |
| A guest link opens more than intended | Guest links stay per document. Project links require an account |

Workflows in a shared project run code on the server with the member's identity. The guide advises inviting as contributors only people the studio trusts to run code there.

### Privacy

An editor can see version history and deleted material, as the PRD states. The invitation dialog repeats this for project grants. Cloudflare operates the relay in profile A and terminates TLS in profile B, so in profile B it can read the traffic. The guide says so.

### Operations

The studio operates one server process and one database. The guide covers a nightly `pg_dump`, a copy of `SECRETS_MASTER_KEY` kept elsewhere, and bucket lifecycle rules. A backup copies the database first and then the bucket. An older database with a newer bucket leaves unreferenced objects, which is harmless. The reverse leaves missing files.

### Observability

New spans cover part upload and completion, with size and duration but no file names. Counters cover resumed parts, hash mismatches, refused commits by code, and denied project reads.

### Compatibility

Every schema change adds tables or nullable columns. Older desktop clients keep the single `PUT` and the two transfer kinds. An older client that receives a project with scripts must ignore kinds it does not know, and the capability exchange tells the server which kinds to list.

## 8. Test plan

Three accounts, three clients and mock providers. No test makes a billable call.

| Code | Scenario | Expected outcome | Where |
| --- | --- | --- | --- |
| T1 | Owner, contributor and reviewer sign in through a mock identity provider. The contributor edits, the reviewer tries to edit, a stranger reads. | Accepted, refused, 404 for documents and media | Server integration |
| T2 | Every document and asset procedure and route, as each role | Matches the role table. The test fails when a new route is missing from its list. | Server integration |
| T3 | Two members edit different documents of one project | Both saves land. Each receives the other's change event. | Server integration |
| T4 | Two linked copies change one script | The second attempt answers `BASE_CHANGED`. After "Keep local", the replaced revision is a recovery copy. | `project-services` |
| T5 | Kill the client after part 3 of 10, then the server after part 6 | Each restart continues after the last completed part. No completed part is sent twice. One commit. | Transfer tests with pause points |
| T6 | Send a part with corrupted bytes, then `complete` | `HASH_MISMATCH`, and nothing is readable | Transfer tests |
| T7 | Remove a contributor between staging and commit | `ACCESS_REMOVED`, nothing written | PostgreSQL |
| T8 | Repeat a commit after a lost response | The recorded result, one change | Exists. Extended to the new kinds |
| T9 | Create each document kind with a stranger's project id | Refused. A planted legacy row gives nobody access. | Server integration |
| T10 | Approve, then edit | The status reads "Approved, changed since", and the approved revision opens | Server integration |
| T11 | A media URL after its lifetime | 403, and the player recovers after one refresh | Web test with a fake clock |
| T12 | Start the studio profile without `OIDC_ISSUER` | Compose exits with the message | Script |

**Smoke test.** `scripts/studio-smoke.mjs` starts the profile with MinIO and a mock identity provider. It publishes a project with a 150 MB file, synchronizes it from a second client, restarts the server mid-upload and reconnects a WebSocket. It is registered as a harness, so `nodetool harness gate` selects it when the profile changes.

**Manual checks.** CI cannot run Mesh, Tunnel, Access or R2. The guide carries a checklist for each, run before a release that changes the profile. It covers desktop sign-in over Mesh, a file above 100 MB over Tunnel, and sign-in with Access as the identity provider, including whether `email_verified` is sent and `sub` stays stable.

Each new check is shown to fail on a build with its rule disabled, as [Harness-First](../HARNESS_FIRST.md#the-rules) requires.

### Mapping to the issue's acceptance criteria

| Criterion | Covered by |
| --- | --- |
| Three accounts, reviewer cannot modify, strangers cannot read | T1, T2, T9 |
| Independent documents update, conflicts are surfaced | T3, T4 |
| Offline, interrupted upload, restart, revocation, no duplicates | T5 to T8 |
| Private assets, documented R2 and transports, other backends supported | T11, the smoke test on MinIO, the guide |
| Limits stated honestly, mock providers | Section 9, the test plan |

## 9. Rollout

Sizes are relative: S is one pull request, M is a few, L is a series behind a flag. `ST` codes belong to this document, and `WP` codes to the native cloud sync design.

### Phase 1: a server a studio can run

| Code | Work | Size | Depends on |
| --- | --- | --- | --- |
| ST1.1 | `NEEDS_POSTGRES` at `open`, and the `transfer` capability | S | None |
| ST1.2 | Project ownership check on every create and upload (F8) | S | None |
| ST1.3 | Server address setting in the desktop app | M | None |
| ST1.4 | `NODETOOL_SIGNED_URL_TTL_SECONDS` and the 403 refresh in media players | M | None |
| ST1.5 | Server address setting in the native apps | S | ST1.3 |
| ST1.6 | Studio Compose file, guide and smoke test | M | ST1.1, ST1.3 |

**What it may claim:** several people with their own accounts share documents one by one and edit them online. Only the owner publishes and synchronizes. Files are limited to 512 MiB, or to the proxy's limit in profile B.

### Phase 2: weak connections and the film documents

| Code | Work | Size | Depends on |
| --- | --- | --- | --- |
| ST2.1 | Multipart in the storage adapters, part routes, client resume | L | ST1.1 |
| ST2.2 | `Range` on receive | S | None |
| ST2.3 | Recovery copies, and transfer of scripts and storyboards with reference rewriting | L | None |
| ST2.4 | Transfer of sketches, JS scripts and apps | M | ST2.3 |

**What it may claim:** an interrupted transfer resumes, and a whole film project can be linked. Two people who change the same document choose a version.

### Phase 3: a shared project

| Code | Work | Size | Depends on |
| --- | --- | --- | --- |
| ST3.1 | One access function, `requireProjectRole`, the route enumeration test | M | ST1.2 |
| ST3.2 | Project grants, events, listing, and the People dialog for a project | L | ST3.1 |
| ST3.3 | Owner and creator rule, asset copy on attach | M | ST3.2 |
| ST3.4 | Transfers and linked copies for contributors | M | ST3.2, ST2.3 |

ST3.1 and ST3.2 are WP4.1 and WP4.3 of the sync design and should be built once, under that plan. Project grants ship behind a server flag until T2 passes for every route.

### Phase 4: review

| Code | Work | Size | Depends on |
| --- | --- | --- | --- |
| ST4.1 | Reviews, status label, reviewer preset | M | ST3.2 |
| ST4.2 | Assignments and the activity feed | M | ST3.2 |
| ST4.3 | Presence roster, if D4 is accepted | S | ST3.2 |

**Rollback.** Turning off the project grant flag removes access that came only from project grants. Rows that members created belong to the owner, so nothing is orphaned. The part protocol is negotiated, and disabling it returns clients to the single `PUT`.

## 10. Risks

| Code | Risk | Mitigation |
| --- | --- | --- |
| R1 | A read path misses the project check, or grants too much | One access function, the lint rule, the enumeration test and the flag |
| R2 | Mesh is in beta and may change | Profile A needs only a private HTTPS route. The guide names alternatives. |
| R3 | `complete` reads the whole file back from storage, which is slow for large files | Run it as a job with a status when a file takes longer than the proxy's response timeout. Measure in the smoke test. |
| R4 | Whole-document conflicts on scripts frustrate a writer and director who work at once | The status shows both changed before anyone edits further. The lasting fix is phase 5 of the sync design. |
| R5 | A studio reads "approved" as "locked" | The changed-since label, and wording in the dialog |
| R6 | One person owns everything, and that person leaves | Moving ownership is not supported today. See Q3. |
| R7 | This plan and the native cloud sync plan drift apart | Shared work packages are named above, and the PRD stays the source for transfer and sharing rules |

## 11. Decisions needed

| Code | Decision | Recommendation |
| --- | --- | --- |
| D1 | Which transport does the guide lead with? | Private network. It works with the desktop app today and has no request size limit. |
| D2 | Does the project owner own what members create? | Yes, with `created_by`. |
| D3 | Do scripts and storyboards join transfer as whole documents before their CRDT phase? | Yes. The PRD's matrix already describes it. |
| D4 | Is a presence roster in scope? | Yes, last, and only as a roster. |
| D5 | Can an agent decide a review? | No, in the first version. |

## 12. Open questions

| Code | Question |
| --- | --- |
| Q1 | Should the desktop app support an Access application in front of the server? Access has [Managed OAuth](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/) for such clients, but NodeTool already uses the `Authorization` header for its own token. A service token header would work, at the price of a shared secret on each computer. |
| Q2 | Should a contributor be able to delete a document they created? This design says no. |
| Q3 | Is transferring a project to another owner needed before a studio can rely on this? |
| Q4 | Should an approved revision be exportable as a delivery copy (WP4.2 of the sync design)? The two would share the stored revision. |
| Q5 | Do Markdown documents need to be a shareable kind? Writers may expect notes to be shared with the project. |

## 13. What was not verified

- No server, desktop app or Cloudflare service was run for this document. The findings come from reading code.
- Cloudflare facts come from its public documentation, read on 2026-12-28. Its 413 page describes proxied domains. No page was found that states the limit for Tunnel hostnames, so F5 assumes that they share it.
- The absence of a request size limit in profile A is inferred from the documentation, which names none.
- Not every read path was enumerated for project grants. That is the first task of ST3.1.
