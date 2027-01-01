/**
 * What sandboxed code can reach of NodeTool's own API, and what it cannot.
 *
 * The capability registry (`@nodetool-ai/agents`, `src/capabilities/`) is the
 * whole surface a guest has: the `nodetool.*` imports, the agent toolbelt and
 * the MCP mount all resolve through it, and `http_request` cannot reach back
 * in because the fetch guard refuses loopback and private ranges. So every
 * procedure in this router either has a capability behind it or does not exist
 * as far as a run is concerned.
 *
 * Before this table, "does not exist" covered two very different things: a
 * surface deliberately kept out of a sandbox, and one nobody had got to yet.
 * They read identically from outside, which is how a security boundary rots —
 * the next person adding a router has no way to tell whether the omission next
 * to theirs was a decision. Each procedure therefore carries one of four
 * verdicts and, for three of them, a reason a reviewer can disagree with:
 *
 * - `capability` — the wire name a run calls instead. Checked to resolve.
 * - `elsewhere`  — reachable, by a differently-shaped capability.
 * - `withheld`   — deliberately out of reach, with the risk stated.
 * - `gap`        — not covered, and not for a security reason. Work, written
 *                  down as work.
 *
 * `tests/sandbox-api-coverage.test.ts` walks the live router and fails when
 * the two disagree in either direction, so a new procedure cannot land
 * unclassified and a stale line cannot outlive the procedure it describes.
 *
 * The recurring shape of the withheld set is worth naming, because it is the
 * rule to apply to the next one: a run may act on the rows its own user owns,
 * and may not touch credentials, billing, other tenants, host control, the
 * transcript of its own behaviour, or anything that grants a third party
 * access. Publishing is the one deliberate exception — `set_workflow_access`
 * exists and is classified `external`, so the gate asks a human first.
 */

/** Why one procedure is or is not reachable from sandboxed code. */
export type SandboxApiVerdict =
  | { readonly capability: string; readonly elsewhere?: never; readonly withheld?: never; readonly gap?: never }
  | { readonly elsewhere: string; readonly capability?: never; readonly withheld?: never; readonly gap?: never }
  | { readonly withheld: string; readonly capability?: never; readonly elsewhere?: never; readonly gap?: never }
  | { readonly gap: string; readonly capability?: never; readonly elsewhere?: never; readonly withheld?: never };

const CLOUD_LOCAL_WITHHELD =
  "The local store of a native app's unsent cloud edits. A run that wrote or " +
  "accepted a draft would change what the app sends to the person's cloud " +
  "account, or drop edits that exist nowhere else.";

const CLOUD_TRANSFER_WITHHELD =
  "The native app's transfer client. It sends local documents to, or " +
  "receives them from, the person's cloud account with an access token only " +
  "the app holds, after the person's review.";

/**
 * Every tRPC procedure path, and what sandboxed code can do about it.
 *
 * Keyed by the dotted path `appRouter._def.procedures` uses, so the test can
 * compare this against the router itself rather than against a copy of it.
 */
export const SANDBOX_API_COVERAGE: Readonly<
  Record<string, SandboxApiVerdict>
> = {
  "admin.me": {
    withheld:
      "Whether the caller is an admin steers the admin UI. A run has no " +
      "admin surface to steer."
  },
  "admin.permissions.getDefault": {
    withheld:
      "Permission flags are set by an admin for every user on the install, " +
      "not by a run for its own owner."
  },
  "admin.permissions.setDefault": {
    withheld:
      "Permission flags are set by an admin for every user on the install, " +
      "not by a run for its own owner."
  },
  "admin.permissions.setUser": {
    withheld:
      "Permission flags are set by an admin for every user on the install, " +
      "not by a run for its own owner."
  },
  "admin.sharing.forUser": {
    withheld:
      "Reviewing and taking back other people's sharing is an admin's " +
      "decision for the whole install, not a run's."
  },
  "admin.sharing.makePrivate": {
    withheld:
      "Reviewing and taking back other people's sharing is an admin's " +
      "decision for the whole install, not a run's."
  },
  "admin.sharing.removeGrant": {
    withheld:
      "Reviewing and taking back other people's sharing is an admin's " +
      "decision for the whole install, not a run's."
  },
  "admin.sharing.revokeLink": {
    withheld:
      "Reviewing and taking back other people's sharing is an admin's " +
      "decision for the whole install, not a run's."
  },
  "admin.quotas.clearUser": {
    withheld:
      "Spend limits are set by an admin for every user on the install, " +
      "not by a run for its own owner."
  },
  "admin.quotas.getDefault": {
    withheld:
      "Spend limits are set by an admin for every user on the install, " +
      "not by a run for its own owner."
  },
  "admin.quotas.setDefault": {
    withheld:
      "Spend limits are set by an admin for every user on the install, " +
      "not by a run for its own owner."
  },
  "admin.quotas.setUser": {
    withheld:
      "Spend limits are set by an admin for every user on the install, " +
      "not by a run for its own owner."
  },
  "admin.users.get": {
    withheld:
      "Account administration reaches every tenant on the install, " +
      "not the caller's own rows."
  },
  "admin.users.list": {
    withheld:
      "Account administration reaches every tenant on the install, " +
      "not the caller's own rows."
  },
  "admin.users.update": {
    withheld:
      "Account administration reaches every tenant on the install, " +
      "not the caller's own rows."
  },
  "agentAccess.createToken": {
    withheld:
      "Minting a bearer token is granting a third party the user's whole " +
      "account. A run that could mint one outlives every bound it has."
  },
  "agentAccess.listTokens": {
    withheld:
      "Enumerating a user's credentials, including which are live. Nothing " +
      "a run does needs the list."
  },
  "agentAccess.mcpConnection": {
    withheld:
      "Describes the remote-access surface and whether it checks a " +
      "credential. Reconnaissance for the two above."
  },
  "agentAccess.revokeToken": {
    withheld:
      "Revoking another agent's credential is denial of service against " +
      "the user's own tooling."
  },
  "agentAccess.getOauthRequest": {
    withheld:
      "Reads a pending OAuth consent request. The consent flow exists to put " +
      "a human between an MCP client and a credential; a run has no business " +
      "seeing what is waiting for that human."
  },
  "agentAccess.approveOauthRequest": {
    withheld:
      "Approving an OAuth consent mints an authorization code — a credential " +
      "grant. A run that could approve one connects an arbitrary client to " +
      "the user's account with no human in the loop."
  },
  "agentAccess.denyOauthRequest": {
    withheld:
      "The deny half of the same human-only consent decision. Letting a run " +
      "answer either way makes it the consent screen."
  },
  "agentAccess.listOauthGrants": {
    withheld:
      "Enumerates which MCP clients hold live grants — credential " +
      "reconnaissance, same rule as listTokens."
  },
  "agentAccess.revokeOauthGrant": {
    withheld:
      "Revoking a connected client's grant is denial of service against the " +
      "user's own tooling, same rule as revokeToken."
  },
  "agentAccess.listDeviceSessions": {
    withheld:
      "Enumerates which computers hold a signed-in desktop session — " +
      "credential reconnaissance, same rule as listOauthGrants."
  },
  "agentAccess.endDeviceSession": {
    withheld:
      "Ending a device session signs the user out of their desktop apps, " +
      "denial of service against the user's own tooling."
  },
  "antigravity.install": {
    withheld:
      "Downloads an executable from a third party into the app data " +
      "directory. Host setup the user asks for in the app, never something " +
      "sandboxed code may do."
  },
  "antigravity.status": {
    gap:
      "Local CLI install state for the Settings card; nothing a headless " +
      "run acts on."
  },
  "dreamina.cancelLogin": {
    withheld:
      "Cancels a user's in-progress Dreamina CLI device authorization in " +
      "Settings, denial of service against the user's sign-in flow."
  },
  "dreamina.install": {
    withheld:
      "Downloads an executable from a third party into the app data " +
      "directory. Host setup the user asks for in the app, never something " +
      "sandboxed code may do."
  },
  "dreamina.logout": {
    withheld:
      "Clears the user's local Dreamina CLI sign-in credentials, denial of " +
      "service against the user's own tooling."
  },
  "dreamina.startLogin": {
    withheld:
      "Starts device authorization against the user's personal Dreamina " +
      "account. Account sign-in requires explicit user action in Settings, " +
      "never sandboxed code."
  },
  "dreamina.status": {
    gap:
      "Local Dreamina CLI install and sign-in state for the Settings card; " +
      "nothing a headless run acts on."
  },
  "appInstances.create": {
    gap: "Instance management is served to the owner UI in phase 1. No sandbox instance capability is exposed yet."
  },
  "appInstances.advance": {
    withheld: "Owner UI instance management uses revision-checked release advancement. Sandboxed code cannot change its own execution snapshot."
  },
  "appInstances.listMetadata": {
    elsewhere: "Owner UI instance switcher pagination. Sandboxed code reads run metadata through the runs capabilities."
  },
  "appInstances.delete": {
    gap: "Instance management is served to the owner UI in phase 1. No sandbox instance capability is exposed yet."
  },
  "appInstances.duplicate": {
    gap: "Instance management is served to the owner UI in phase 1. No sandbox instance capability is exposed yet."
  },
  "appInstances.ensureDefault": {
    gap: "Instance management is served to the owner UI in phase 1. No sandbox instance capability is exposed yet."
  },
  "appInstances.get": {
    gap: "Instance management is served to the owner UI in phase 1. No sandbox instance capability is exposed yet."
  },
  "appInstances.list": {
    gap: "Instance management is served to the owner UI in phase 1. No sandbox instance capability is exposed yet."
  },
  "appInstances.update": {
    gap: "Instance management is served to the owner UI in phase 1. No sandbox instance capability is exposed yet."
  },
  "appRuns.get": {
    elsewhere: "get_run provides the shared run summary and bounded app inputs and outputs. Executable snapshots remain on the app API."
  },
  "appRuns.list": {
    elsewhere: "list_runs filters app history by app and instance through the shared runs service."
  },
  "appRuns.delete": {
    gap: "Run history deletion is available to the owner UI. No sandbox capability for deleting history is exposed."
  },
  "appRuns.reserve": {
    withheld: "The app UI and execution host own run admission and settlement. Sandboxed work must not reserve or rewrite its own recorded outcome."
  },
  "appRuns.update": {
    withheld: "The app UI and execution host own run admission and settlement. Sandboxed work must not reserve or rewrite its own recorded outcome."
  },
  "runs.list": { capability: "list_runs" },
  "runs.get": { capability: "get_run" },
  "runs.trace": { capability: "get_run_trace" },
  "runs.logs": { capability: "get_run_logs" },
  "runs.await": { capability: "await_run" },
  "runs.updates": {
    elsewhere: "Cursor updates serve the UI and CLI tail. Sandboxed readers poll get_run_trace and get_run_logs or wait with await_run."
  },
  "applications.beginInvocation": {
    withheld:
      "Spend governance. A run that could raise its own ceiling is " +
      "not bounded by one."
  },
  "applications.budget": {
    withheld:
      "Spend governance. A run that could raise its own ceiling is " +
      "not bounded by one."
  },
  "applications.create": {
    gap:
      "Authoring an app is the `ui_app_*` editor contract and the " +
      "`app build` harness, not a capability — see " +
      "capabilities/apps.ts."
  },
  "applications.delete": { capability: "delete_app" },
  "applications.deploy": {
    withheld:
      "Deploying serves the app from a URL that needs no login and runs " +
      "on the owner's keys and budget. It is the strongest publishing " +
      "decision in the product, and a run that could make it could put " +
      "someone's account behind a link they never handed out."
  },
  "applications.deployment": {
    withheld:
      "The deployment token is the link. Reading it is handing out the " +
      "link, which is the same act as deploying."
  },
  "applications.undeploy": {
    withheld:
      "Withdrawing a link is the owner's call about who still reaches " +
      "their app. A run that could revoke one could take an app offline " +
      "for everyone using it."
  },
  "applications.get": { capability: "get_app" },
  "applications.invocations": {
    withheld:
      "Spend governance. A run that could raise its own ceiling is " +
      "not bounded by one."
  },
  "applications.list": { capability: "list_apps" },
  "applications.publish": {
    withheld:
      "Releasing publishes an app to people other than its author and " +
      "starts billing them against its budget. A run that could cut a " +
      "release could spend money in someone else's name."
  },
  "applications.release": {
    withheld:
      "Releasing publishes an app to people other than its author and " +
      "starts billing them against its budget. A run that could cut a " +
      "release could spend money in someone else's name."
  },
  "applications.released": {
    withheld:
      "Releasing publishes an app to people other than its author and " +
      "starts billing them against its budget. A run that could cut a " +
      "release could spend money in someone else's name."
  },
  "applications.releasedDocument": {
    gap:
      "Bundle import/export gathers the pinned workflow and script " +
      "sources through lib/applications-service.ts, which raises HTTP " +
      "errors; a copy in the sandbox would be a second implementation " +
      "of the pinning rules. Moving that service below the transport " +
      "is its own change."
  },
  "applications.setBudget": {
    withheld:
      "Spend governance. A run that could raise its own ceiling is " +
      "not bounded by one."
  },
  "applications.settleInvocation": {
    withheld:
      "Spend governance. A run that could raise its own ceiling is " +
      "not bounded by one."
  },
  "applications.update": {
    gap:
      "Authoring an app is the `ui_app_*` editor contract and the " +
      "`app build` harness, not a capability — see " +
      "capabilities/apps.ts."
  },
  "applications.usage": {
    withheld:
      "Spend governance. A run that could raise its own ceiling is " +
      "not bounded by one."
  },
  "applications.versions": {
    withheld:
      "Releasing publishes an app to people other than its author and " +
      "starts billing them against its budget. A run that could cut a " +
      "release could spend money in someone else's name."
  },
  "assets.collect": {
    gap:
      "Copies a project's linked files into its folder. A creator runs it " +
      "from the project menu or before an export. A run cannot create " +
      "linked assets, and their bytes are already readable through " +
      "read_asset, so nothing is withheld. Nothing headless calls it yet."
  },
  "assets.copyToProject": {
    elsewhere:
      "Agent document writes copy an asset of another project into the " +
      "run's project themselves (localizeDocumentAssets), so sandboxed " +
      "code never needs to ask for the copy."
  },
  "assets.createUpload": {
    elsewhere:
      "save_asset writes an asset from bytes, a workspace file or a " +
      "URL in one call. The two-step signed-upload handshake exists " +
      "for a browser streaming a large file straight to object " +
      "storage."
  },
  "assets.createExternal": {
    withheld:
      "A stored external path is a standing read capability on the " +
      "host filesystem. Only the desktop renderer, acting on a file the " +
      "user dropped, may create one."
  },
  "assets.delete": {
    withheld:
      "Deleting an asset also deletes its stored bytes, and a folder " +
      "delete recurses through everything under it. The storage " +
      "cascade lives in the HTTP layer, and irreversible bulk loss of " +
      "a user's media library is the largest-blast-radius write in " +
      "the API — the wrong thing to put one prompt injection away."
  },
  "assets.ensureProxy": {
    gap:
      "A preview proxy only speeds up seeking in the timeline editor's " +
      "preview. No headless consumer: renders and exports read the original."
  },
  "assets.ensureThumbnail": {
    gap:
      "Background thumbnail repair only serves asset browser previews in the " +
      "UI. No headless consumer: runs read the asset bytes directly."
  },
  "assets.storeThumbnail": {
    gap:
      "Stores the picture a browser drew of a 3D model for the asset browser. " +
      "No headless consumer: a run renders a model with `render_model3d`."
  },
  "assets.externalImportConfig": {
    gap:
      "Tells the desktop renderer when to reference a dropped file in " +
      "place. No headless consumer: a run cannot create external assets."
  },
  "assets.finalizeUpload": {
    elsewhere:
      "save_asset writes an asset from bytes, a workspace file or a " +
      "URL in one call. The two-step signed-upload handshake exists " +
      "for a browser streaming a large file straight to object " +
      "storage."
  },
  "assets.get": { capability: "get_asset" },
  "assets.list": { capability: "list_assets" },
  "assets.recursive": {
    elsewhere:
      "Walk the tree with list_assets, which takes a parent."
  },
  "assets.relinkExternal": {
    withheld:
      "Relinking stores a new host path on an asset, the same standing " +
      "read capability as creating an external reference. Only the " +
      "desktop renderer, acting on a file the user picked, may do it."
  },
  "assets.resolve": {
    elsewhere:
      "get_asset returns one asset with its URLs. The batch form, with " +
      "local file paths on a local server, exists for a native client " +
      "that resolves a document's media before it plays."
  },
  "assets.search": { capability: "asset_search" },
  "assets.update": { capability: "update_asset" },
  "cloudLocal.drafts.accept": { withheld: CLOUD_LOCAL_WITHHELD },
  "cloudLocal.drafts.discard": { withheld: CLOUD_LOCAL_WITHHELD },
  "cloudLocal.drafts.get": { withheld: CLOUD_LOCAL_WITHHELD },
  "cloudLocal.drafts.list": { withheld: CLOUD_LOCAL_WITHHELD },
  "cloudLocal.drafts.markUnsent": { withheld: CLOUD_LOCAL_WITHHELD },
  "cloudLocal.drafts.put": { withheld: CLOUD_LOCAL_WITHHELD },
  "cloudLocal.openState.get": { withheld: CLOUD_LOCAL_WITHHELD },
  "cloudLocal.openState.record": { withheld: CLOUD_LOCAL_WITHHELD },
  "cloudTransfer.send.capture": { withheld: CLOUD_TRANSFER_WITHHELD },
  "cloudTransfer.send.run": { withheld: CLOUD_TRANSFER_WITHHELD },
  "cloudTransfer.send.cancel": { withheld: CLOUD_TRANSFER_WITHHELD },
  "cloudTransfer.receive.capture": { withheld: CLOUD_TRANSFER_WITHHELD },
  "cloudTransfer.receive.run": { withheld: CLOUD_TRANSFER_WITHHELD },
  "cloudTransfer.receive.cancel": { withheld: CLOUD_TRANSFER_WITHHELD },
  "cloudTransfer.link": { withheld: CLOUD_TRANSFER_WITHHELD },
  "cloudTransfer.resume": { withheld: CLOUD_TRANSFER_WITHHELD },
  "codeGen.generate": {
    elsewhere:
      "Sandboxed code authors node bodies with validate_code / " +
      "run_code / test_code."
  },
  "collections.create": { capability: "create_collection" },
  "collections.delete": { capability: "delete_collection" },
  "collections.list": { capability: "list_collections" },
  "collections.update": {
    gap:
      "Renaming a collection and editing its metadata. Reachable only " +
      "by recreating it today; not yet worth a capability of its own."
  },
  "costs.dashboard": { capability: "get_cost_summary" },
  "credits.setPlan": {
    withheld:
      "Billing. `status` reads a balance and the other two move " +
      "money; get_cost_summary covers what a run legitimately needs " +
      "to know about spend."
  },
  "credits.status": {
    withheld:
      "Billing. `status` reads a balance and the other two move " +
      "money; get_cost_summary covers what a run legitimately needs " +
      "to know about spend."
  },
  "credits.topup": {
    withheld:
      "Billing. `status` reads a balance and the other two move " +
      "money; get_cost_summary covers what a run legitimately needs " +
      "to know about spend."
  },
  "customProviders.delete": {
    withheld:
      "Custom providers hold API keys. `list` returns the configured " +
      "endpoints and `save`/`test` write and exercise credentials, so " +
      "the whole router is credential surface."
  },
  "customProviders.list": {
    withheld:
      "Custom providers hold API keys. `list` returns the configured " +
      "endpoints and `save`/`test` write and exercise credentials, so " +
      "the whole router is credential surface."
  },
  "customProviders.save": {
    withheld:
      "Custom providers hold API keys. `list` returns the configured " +
      "endpoints and `save`/`test` write and exercise credentials, so " +
      "the whole router is credential surface."
  },
  "customProviders.test": {
    withheld:
      "Custom providers hold API keys. `list` returns the configured " +
      "endpoints and `save`/`test` write and exercise credentials, so " +
      "the whole router is credential surface."
  },
  "documents.index": {
    gap:
      "The project navigator's one read: every kind of document in a " +
      "project, name and id only. Same grouping surface as " +
      "`projects.documents` — a run enumerates each kind through its own " +
      "`list_*` capability, and what it cannot do is ask which of them " +
      "belong together."
  },
  "documents.live.applyBatch": {
    elsewhere:
      "Interactive live-session batch mutation transport for open editors. " +
      "Sandboxed runs edit each document kind through its own domain " +
      "capability rather than raw live-session revision envelopes."
  },
  "documents.live.applyOp": {
    elsewhere:
      "Interactive live-session single-operation mutation transport for " +
      "open editors. Sandboxed runs edit each document kind through its " +
      "own domain capability rather than raw live-session revision ops."
  },
  "documents.live.checkpoint": {
    elsewhere:
      "Creates a named version snapshot from an interactive live editor " +
      "session. Sandboxed runs create or update documents through each " +
      "kind's own domain capability."
  },
  "documents.live.commitPatch": {
    elsewhere:
      "Commits an optimistic live-session document patch with revision " +
      "reconciling for open editors. Sandboxed runs edit documents " +
      "through each kind's own domain capability."
  },
  "documents.live.getDeltasSince": {
    elsewhere:
      "Incremental revision delta catch-up stream for an open editor " +
      "session. Sandboxed runs read current document state through each " +
      "kind's own `get_*` capability."
  },
  "documents.live.getSnapshot": {
    elsewhere:
      "Authoritative live-session snapshot and undo-history bootstrap " +
      "for an open editor. Sandboxed runs read documents through each " +
      "kind's own `get_*` capability."
  },
  "documents.live.redo": {
    elsewhere:
      "Interactive live-session redo stack step for an open editor. " +
      "Sandboxed runs apply explicit edits through each document kind's " +
      "own domain capability."
  },
  "documents.live.uiHint": {
    withheld:
      "Broadcasts ephemeral collaborative UI hints such as viewport or " +
      "selection focus between open editor sessions. A sandboxed run has " +
      "no editor UI session to steer."
  },
  "documents.live.undo": {
    elsewhere:
      "Interactive live-session undo stack step for an open editor. " +
      "Sandboxed runs apply explicit edits through each document kind's " +
      "own domain capability."
  },
  "documentSharing.accept": {
    withheld:
      "Sharing grants named people and link holders access to a " +
      "document. Handing access to a *particular* account is the " +
      "user's decision, as it is for `workflows.sharing`."
  },
  "documentSharing.createLink": {
    withheld:
      "Sharing grants named people and link holders access to a " +
      "document. Handing access to a *particular* account is the " +
      "user's decision, as it is for `workflows.sharing`."
  },
  "documentSharing.createGuestLink": {
    withheld:
      "A guest link lets people without an account into a document. " +
      "Opening a document to them is the user's decision, as it is for " +
      "`documentSharing.createLink`."
  },
  "documentSharing.get": {
    withheld:
      "Sharing grants named people and link holders access to a " +
      "document. Handing access to a *particular* account is the " +
      "user's decision, as it is for `workflows.sharing`."
  },
  "documentSharing.removeCollaborator": {
    withheld:
      "Sharing grants named people and link holders access to a " +
      "document. Handing access to a *particular* account is the " +
      "user's decision, as it is for `workflows.sharing`."
  },
  "documentSharing.revokeLink": {
    withheld:
      "Sharing grants named people and link holders access to a " +
      "document. Handing access to a *particular* account is the " +
      "user's decision, as it is for `workflows.sharing`."
  },
  "documentSharing.invite": {
    withheld:
      "Sharing grants named people and link holders access to a " +
      "document. Handing access to a *particular* account is the " +
      "user's decision, as it is for `workflows.sharing`."
  },
  "documentSharing.setRole": {
    withheld:
      "Sharing grants named people and link holders access to a " +
      "document. Handing access to a *particular* account is the " +
      "user's decision, as it is for `workflows.sharing`."
  },
  "documentSharing.access": {
    withheld:
      "Reports the caller's own role and options on a shared " +
      "document, with the grants they come from. A run acts on the " +
      "documents its own user owns, so there is nothing to ask."
  },
  "documentSharing.setLinkOptions": {
    withheld:
      "Sharing grants named people and link holders access to a " +
      "document. Handing access to a *particular* account is the " +
      "user's decision, as it is for `workflows.sharing`."
  },
  "documentSharing.setInvitationOptions": {
    withheld:
      "Sharing grants named people and link holders access to a " +
      "document. Handing access to a *particular* account is the " +
      "user's decision, as it is for `workflows.sharing`."
  },
  "documentSharing.dismissNotice": {
    withheld:
      "Dismisses a notice shown to the owner in the share dialog. " +
      "It is the owner's acknowledgement, not a run's."
  },
  "documentSharing.sharedWithMe": {
    withheld:
      "Lists other users' documents the user was given access to, and " +
      "their owners. A run acts on the rows its own user owns."
  },
  "externalMcp.catalog": {
    withheld:
      "External MCP servers carry commands, env vars and headers that may " +
      "name secrets. `save`/`probe` spawn or connect to one, so the whole " +
      "router is credential and host-process surface."
  },
  "externalMcp.delete": {
    withheld:
      "External MCP servers carry commands, env vars and headers that may " +
      "name secrets. `save`/`probe` spawn or connect to one, so the whole " +
      "router is credential and host-process surface."
  },
  "externalMcp.disconnectConnection": {
    withheld:
      "Revokes and deletes an external MCP OAuth connection. Credential " +
      "management belongs to Settings, not sandboxed runs."
  },
  "externalMcp.list": {
    withheld:
      "External MCP servers carry commands, env vars and headers that may " +
      "name secrets. `save`/`probe` spawn or connect to one, so the whole " +
      "router is credential and host-process surface."
  },
  "externalMcp.listConnections": {
    withheld:
      "Lists connected external MCP OAuth accounts and spend-consent state. " +
      "Credential and account management belongs to Settings, not sandboxed runs."
  },
  "externalMcp.presets": {
    withheld:
      "Lists Settings presets for connecting external MCP OAuth servers. " +
      "Connection setup belongs to Settings, not sandboxed runs."
  },
  "externalMcp.probe": {
    withheld:
      "External MCP servers carry commands, env vars and headers that may " +
      "name secrets. `save`/`probe` spawn or connect to one, so the whole " +
      "router is credential and host-process surface."
  },
  "externalMcp.save": {
    withheld:
      "External MCP servers carry commands, env vars and headers that may " +
      "name secrets. `save`/`probe` spawn or connect to one, so the whole " +
      "router is credential and host-process surface."
  },
  "externalMcp.testConnection": {
    withheld:
      "Tests a connected external MCP OAuth server using the user's OAuth " +
      "tokens. Credential verification belongs to Settings, not sandboxed runs."
  },
  "externalMcp.updateConnectionConsent": {
    withheld:
      "Updates user-owned spend-consent and background-generation policy for " +
      "an external MCP connection. Sandboxed runs must not grant themselves " +
      "account-billed spend consent."
  },
  "extension.installHost": {
    withheld:
      "Writes a native messaging host into the user's browser profiles " +
      "and an executable wrapper into their home directory. Host setup the " +
      "user asks for in the app, never something sandboxed code may do."
  },
  "extension.pairInfo": {
    withheld:
      "Returns the local pairing secret that authorizes Chrome to open the " +
      "CDP bridge to the user's signed-in browser; sandboxed code must never " +
      "read bridge credentials."
  },
  "extension.status": {
    gap:
      "Browser-extension liveness; nothing a headless run acts on."
  },
  "files.createFolder": {
    elsewhere:
      "The sandbox writes inside its workspace, where mkdir is its own."
  },
  "files.list": {
    elsewhere:
      "The sandbox has its own contained list_directory and glob."
  },
  "fonts.list": { capability: "list_fonts" },
  "healthz": {
    elsewhere:
      "Liveness of a server the in-process capabilities do not use."
  },
  "integrations.confirmLink": {
    withheld:
      "Integration linking mints and redeems codes that grant a third " +
      "party access to this account. A run that could complete a link " +
      "could hand that access to whoever wrote the prompt."
  },
  "integrations.createLinkCode": {
    withheld:
      "Integration linking mints and redeems codes that grant a third " +
      "party access to this account. A run that could complete a link " +
      "could hand that access to whoever wrote the prompt."
  },
  "integrations.describeLinkCode": {
    withheld:
      "Integration linking mints and redeems codes that grant a third " +
      "party access to this account. A run that could complete a link " +
      "could hand that access to whoever wrote the prompt."
  },
  "integrations.list": {
    withheld:
      "Integration linking mints and redeems codes that grant a third " +
      "party access to this account. A run that could complete a link " +
      "could hand that access to whoever wrote the prompt."
  },
  "integrations.unlink": {
    withheld:
      "Integration linking mints and redeems codes that grant a third " +
      "party access to this account. A run that could complete a link " +
      "could hand that access to whoever wrote the prompt."
  },
  "generations.cancel": { capability: "cancel_generation" },
  "generations.estimateCost": {
    gap: "Pre-run cost estimate from bundled pricing catalogs for external clients; no sandbox capability exposes it yet."
  },
  "generations.get": { capability: "get_generation" },
  "generations.list": { capability: "list_generations" },
  "generations.listModelPrices": {
    gap: "Bundled catalog unit prices for external clients; no sandbox capability exposes it yet."
  },
  "jobs.cancel": { capability: "cancel_job" },
  "jobs.get": { capability: "get_job" },
  "jobs.list": { capability: "list_jobs" },
  "jobs.snapshot": {
    gap: "Editor-shaped graph and params of a past run, for reopening it in the editor. No sandbox capability returns a job's graph yet."
  },
  "jobs.triggerStart": {
    withheld:
      "Arming a trigger schedules execution that outlives the run " +
      "that armed it. A prompt injection that can leave a recurring " +
      "job behind survives the conversation it arrived in."
  },
  "jobs.triggerStop": {
    withheld:
      "Arming a trigger schedules execution that outlives the run " +
      "that armed it. A prompt injection that can leave a recurring " +
      "job behind survives the conversation it arrived in."
  },
  "jobs.triggersRunning": {
    withheld:
      "The registration projection carries the webhook token and " +
      "secret, so reading it hands the guest a credential."
  },
  "jsScripts.create": { capability: "save_js_script" },
  "jsScripts.delete": { capability: "delete_js_script" },
  "jsScripts.documentVersions.create": { capability: "create_js_script_version" },
  "jsScripts.documentVersions.delete": { capability: "delete_js_script_version" },
  "jsScripts.documentVersions.get": { capability: "get_js_script_version" },
  "jsScripts.documentVersions.list": { capability: "list_js_script_versions" },
  "jsScripts.documentVersions.restore": { capability: "restore_js_script_version" },
  "jsScripts.get": { capability: "get_js_script" },
  "jsScripts.list": { capability: "list_js_scripts" },
  "jsScripts.palette": {
    elsewhere:
      "Editor palette metadata; list_js_scripts is the headless " +
      "discovery surface."
  },
  "jsScripts.update": { capability: "save_js_script" },
  "mcpConfig.install": {
    withheld:
      "Installing an MCP server registers code the host will execute " +
      "and credentials it will hold."
  },
  "mcpConfig.status": {
    withheld:
      "Installing an MCP server registers code the host will execute " +
      "and credentials it will hold."
  },
  "mcpConfig.uninstall": {
    withheld:
      "Installing an MCP server registers code the host will execute " +
      "and credentials it will hold."
  },
  "messages.create": {
    withheld:
      "Chat history is the record of what a run was asked to do and " +
      "what it did. A run that could append messages could fabricate " +
      "conversation history, so the threads module is read-only by design " +
      "— see capabilities/threads.ts."
  },
  "messages.get": {
    elsewhere:
      "get_thread returns a thread with its messages."
  },
  "messages.list": {
    elsewhere:
      "get_thread returns a thread with its messages."
  },
  "messages.rewind": {
    withheld:
      "Chat history is the record of what a run was asked to do and " +
      "what it did. A run that could rewrite or delete a conversation " +
      "could erase the evidence of its own behaviour, so the threads " +
      "module is read-only by design — see capabilities/threads.ts."
  },
  "messages.switchVersion": {
    withheld:
      "Switching versions rewrites which history a conversation holds. " +
      "The threads module is read-only by design — see " +
      "capabilities/threads.ts."
  },
  "messages.versions": {
    elsewhere:
      "get_thread returns the conversation as it stands; earlier versions " +
      "are a view for the person in the chat."
  },
  "models.all": { capability: "list_models" },
  "models.asr": {
    elsewhere:
      "find_model resolves a model by capability; list_models and " +
      "list_provider_models enumerate the catalogs."
  },
  "models.asrByProvider": {
    elsewhere:
      "find_model resolves a model by capability; list_models and " +
      "list_provider_models enumerate the catalogs."
  },
  "models.audioToAudio": {
    elsewhere:
      "find_model resolves a model by capability; list_models and " +
      "list_provider_models enumerate the catalogs."
  },
  "models.audioToAudioByProvider": {
    elsewhere:
      "find_model resolves a model by capability; list_models and " +
      "list_provider_models enumerate the catalogs."
  },
  "models.availableForKind": {
    elsewhere:
      "find_model resolves a model by capability; list_models and " +
      "list_provider_models enumerate the catalogs."
  },
  "models.embeddingByProvider": {
    elsewhere:
      "find_model resolves a model by capability; list_models and " +
      "list_provider_models enumerate the catalogs."
  },
  "models.huggingfaceByType": {
    withheld:
      "Model management writes to host disk and pulls gigabytes from " +
      "a third party. A run that could start or delete a download " +
      "could fill the disk or remove a model other runs depend on."
  },
  "models.huggingfaceCacheStatus": {
    withheld:
      "Model management writes to host disk and pulls gigabytes from " +
      "a third party. A run that could start or delete a download " +
      "could fill the disk or remove a model other runs depend on."
  },
  "models.huggingfaceDelete": {
    withheld:
      "Model management writes to host disk and pulls gigabytes from " +
      "a third party. A run that could start or delete a download " +
      "could fill the disk or remove a model other runs depend on."
  },
  "models.huggingfaceHubSearch": {
    elsewhere:
      "Searching a third-party hub is web_search and http_request, " +
      "which run behind the SSRF guard and the fetch cap."
  },
  "models.huggingfaceList": {
    withheld:
      "Model management writes to host disk and pulls gigabytes from " +
      "a third party. A run that could start or delete a download " +
      "could fill the disk or remove a model other runs depend on."
  },
  "models.huggingfaceSearch": {
    elsewhere:
      "Searching a third-party hub is web_search and http_request, " +
      "which run behind the SSRF guard and the fetch cap."
  },
  "models.imageByProvider": {
    elsewhere:
      "find_model resolves a model by capability; list_models and " +
      "list_provider_models enumerate the catalogs."
  },
  "models.llmByProvider": {
    elsewhere:
      "find_model resolves a model by capability; list_models and " +
      "list_provider_models enumerate the catalogs."
  },
  "models.mediaOptions": {
    elsewhere:
      "find_model resolves a model by capability; list_models and " +
      "list_provider_models enumerate the catalogs."
  },
  "models.model3d": {
    gap:
      "find_model and list_provider_models do not list 3D generation " +
      "models yet. Not a security limit: the catalog is public provider data."
  },
  "models.model3dByProvider": {
    gap:
      "find_model and list_provider_models do not list 3D generation " +
      "models yet. Not a security limit: the catalog is public provider data."
  },
  "models.music": {
    elsewhere:
      "find_model resolves a model by capability; list_models and " +
      "list_provider_models enumerate the catalogs."
  },
  "models.musicByProvider": {
    elsewhere:
      "find_model resolves a model by capability; list_models and " +
      "list_provider_models enumerate the catalogs."
  },
  "models.ollamaStatus": {
    withheld: "Host connection status is shown by provider setup, not exposed to workflow scripts."
  },
  "models.ollama": {
    withheld:
      "Model management writes to host disk and pulls gigabytes from " +
      "a third party. A run that could start or delete a download " +
      "could fill the disk or remove a model other runs depend on."
  },
  "models.ollamaDelete": {
    withheld:
      "Model management writes to host disk and pulls gigabytes from " +
      "a third party. A run that could start or delete a download " +
      "could fill the disk or remove a model other runs depend on."
  },
  "models.providers": { capability: "list_provider_models" },
  "models.pullOllamaModel": {
    withheld:
      "Model management writes to host disk and pulls gigabytes from " +
      "a third party. A run that could start or delete a download " +
      "could fill the disk or remove a model other runs depend on."
  },
  "models.rankedKeys": {
    elsewhere:
      "The model menu uses these keys for display ordering. find_model " +
      "already applies the same rankings when selecting models for a run."
  },
  "models.rerankByProvider": {
    gap:
      "The owner UI lists rerank models by provider. Sandbox model " +
      "discovery does not yet expose rerank catalogs."
  },
  "models.recommended": {
    elsewhere:
      "find_model resolves a model by capability; list_models and " +
      "list_provider_models enumerate the catalogs."
  },
  "models.recommendedAsr": {
    elsewhere:
      "find_model resolves a model by capability; list_models and " +
      "list_provider_models enumerate the catalogs."
  },
  "models.recommendedImageImageToImage": {
    elsewhere:
      "find_model resolves a model by capability; list_models and " +
      "list_provider_models enumerate the catalogs."
  },
  "models.recommendedImageTextToImage": {
    elsewhere:
      "find_model resolves a model by capability; list_models and " +
      "list_provider_models enumerate the catalogs."
  },
  "models.recommendedLanguageEmbedding": {
    elsewhere:
      "find_model resolves a model by capability; list_models and " +
      "list_provider_models enumerate the catalogs."
  },
  "models.recommendedTts": {
    elsewhere:
      "find_model resolves a model by capability; list_models and " +
      "list_provider_models enumerate the catalogs."
  },
  "models.recommendedVideoImageToVideo": {
    elsewhere:
      "find_model resolves a model by capability; list_models and " +
      "list_provider_models enumerate the catalogs."
  },
  "models.recommendedVideoTextToVideo": {
    elsewhere:
      "find_model resolves a model by capability; list_models and " +
      "list_provider_models enumerate the catalogs."
  },
  "models.transformersJsByType": {
    elsewhere:
      "find_model resolves a model by capability; list_models and " +
      "list_provider_models enumerate the catalogs."
  },
  "models.transformersJsRecommended": {
    elsewhere:
      "find_model resolves a model by capability; list_models and " +
      "list_provider_models enumerate the catalogs."
  },
  "models.tts": {
    elsewhere:
      "find_model resolves a model by capability; list_models and " +
      "list_provider_models enumerate the catalogs."
  },
  "models.ttsByProvider": {
    elsewhere:
      "find_model resolves a model by capability; list_models and " +
      "list_provider_models enumerate the catalogs."
  },
  "models.video": {
    elsewhere:
      "find_model resolves a model by capability; list_models and " +
      "list_provider_models enumerate the catalogs."
  },
  "models.videoByProvider": {
    elsewhere:
      "find_model resolves a model by capability; list_models and " +
      "list_provider_models enumerate the catalogs."
  },
  "nodes.get": { capability: "get_node_info" },
  "nodes.list": { capability: "list_nodes" },
  "nodes.replicateStatus": {
    gap:
      "Whether a Replicate token is configured; list_secrets reports " +
      "the same thing by name."
  },
  "openverse.import": {
    elsewhere:
      "save_asset writes an asset from a URL in one call, and a run can " +
      "copy the license record into the asset's metadata itself. This " +
      "procedure exists so the asset browser can import by Openverse id."
  },
  "openverse.search": {
    gap:
      "Searching Openverse for openly licensed media is an asset-browser " +
      "feature today. No capability wraps it, so a run reaches it only " +
      "through http_request against the public API, without the " +
      "user's Openverse credentials."
  },
  "packs.getTrust": {
    withheld:
      "Pack installation and trust decide which third-party code the " +
      "host will run and which SKILL.md is read as instructions " +
      "rather than as untrusted text. A run that could grant itself " +
      "trust could escalate a prompt injection into executed code."
  },
  "packs.list": { capability: "list_sandbox_packages" },
  "packs.listBuiltins": {
    withheld:
      "Pack installation and trust decide which third-party code the " +
      "host will run and which SKILL.md is read as instructions " +
      "rather than as untrusted text. A run that could grant itself " +
      "trust could escalate a prompt injection into executed code."
  },
  "packs.reload": {
    withheld:
      "Pack installation and trust decide which third-party code the " +
      "host will run and which SKILL.md is read as instructions " +
      "rather than as untrusted text. A run that could grant itself " +
      "trust could escalate a prompt injection into executed code."
  },
  "packs.runtimeStatuses": {
    withheld:
      "Pack installation and trust decide which third-party code the " +
      "host will run and which SKILL.md is read as instructions " +
      "rather than as untrusted text. A run that could grant itself " +
      "trust could escalate a prompt injection into executed code."
  },
  "packs.sandboxModules": {
    elsewhere:
      "Compiled-module diagnostics; list_sandbox_packages reports " +
      "what a session can import."
  },
  "packs.sandboxPackageDocs": { capability: "get_sandbox_package_docs" },
  "packs.setBuiltinEnabled": {
    withheld:
      "Pack installation and trust decide which third-party code the " +
      "host will run and which SKILL.md is read as instructions " +
      "rather than as untrusted text. A run that could grant itself " +
      "trust could escalate a prompt injection into executed code."
  },
  "packs.setTrust": {
    withheld:
      "Pack installation and trust decide which third-party code the " +
      "host will run and which SKILL.md is read as instructions " +
      "rather than as untrusted text. A run that could grant itself " +
      "trust could escalate a prompt injection into executed code."
  },
  "people.search": {
    withheld:
      "Looking people up in the user directory serves inviting them, " +
      "which stays with the user."
  },
  "projects.assignDocument": { capability: "move_to_project" },
  "projects.archive": {
    elsewhere: "`update_project` with `archived: true` archives a project."
  },
  "projects.archived": {
    elsewhere: "`list_projects` with `archived: true` lists archived projects."
  },
  "projects.copyDocument": {
    gap:
      "Copies a document and its owned dependency closure into another " +
      "project. The caller owns both sides, but no sandbox capability " +
      "yet exposes the operation-wide reference remapping contract."
  },
  "projects.create": { capability: "create_project" },
  "projects.delete": { capability: "delete_project" },
  "projects.documentPage": {
    gap:
      "Same grouping surface as `projects.get`. One page of its document " +
      "cards, for the start page."
  },
  "projects.documentByFile": {
    elsewhere:
      "A workflow or timeline file carries its document's `id`. A run reads " +
      "the file through its workspace and opens the document with " +
      "`get_workflow` or `get_timeline`."
  },
  "projects.documents": {
    gap:
      "Lists the documents in a project. A run enumerates each kind " +
      "through its own `list_*` capability today; what it cannot do is " +
      "ask which of them belong together."
  },
  "projects.fileAsset": {
    elsewhere:
      "Gives a file placed in the project folder its asset row so the app " +
      "can open it in an editor. A run reads and writes the file through " +
      "its workspace with `read_file` and `write_file`, which need no row."
  },
  "projects.fileThumbnail": {
    elsewhere:
      "A sketch file's thumbnail is a PNG inside its `.sketch.ora` zip. A run " +
      "reads the file through its workspace, and `render_sketch` renders a " +
      "sketch it needs to see."
  },
  "projects.get": { capability: "get_project" },
  "projects.list": { capability: "list_projects" },
  "projects.summaries": { capability: "summarize_projects" },
  "projects.migration.confirm": {
    withheld:
      "Starts moving the user's project files into a new folder layout. " +
      "The user confirms that move in the app, and a run must not start " +
      "it for them."
  },
  "projects.migration.dismiss": {
    withheld:
      "Closes the user's migration prompt without moving files. That " +
      "choice belongs to the user in the app, not to a run."
  },
  "projects.migration.pause": {
    withheld:
      "Stops a migration that is moving the user's project files. Pausing " +
      "and resuming it are the user's choices in the app, not a run's."
  },
  "projects.migration.plan": {
    withheld:
      "Computes and records the migration plan the user reviews before " +
      "confirming. It steps the app-level migration state machine, which " +
      "a run has no part in."
  },
  "projects.migration.resume": {
    withheld:
      "Restarts a paused migration of the user's project files. Pausing " +
      "and resuming it are the user's choices in the app, not a run's."
  },
  "projects.migration.retry": {
    withheld:
      "Restarts a failed migration of the user's project files. Retrying " +
      "it is the user's choice in the app, not a run's."
  },
  "projects.migration.status": {
    withheld:
      "Reports where the install's folder migration stands, which only " +
      "drives the migration banner in the app. A run has no reason to " +
      "know it, so it stays denied."
  },
  "projects.openFolder": {
    withheld:
      "Takes an absolute host path and makes that folder a project, which " +
      "a run could then list and write through its workspace. That is " +
      "host-path read and write, the risk `workspace.create` is withheld for."
  },
  "projects.relocate": {
    withheld:
      "Points a project at an absolute host path, which a run could then " +
      "list and write through its workspace. That is host-path read and " +
      "write, the risk `workspace.update` is withheld for."
  },
  "projects.restore": {
    elsewhere: "`update_project` with `archived: false` restores a project."
  },
  "projects.restoreDocumentFile": {
    elsewhere:
      "Saving the document writes its file again: `update_workflow` for a " +
      "workflow, `set_timeline_document` for a timeline."
  },
  "projects.restoreTabs": {
    elsewhere:
      "Frontend session restoration validates each saved resource through " +
      "its type-specific lookup. A run reaches those resources through the " +
      "corresponding get and list capabilities, not the browser's tab session."
  },
  "projects.thread": {
    gap:
      "Names — creating on first ask — the conversation that builds a " +
      "project, so its overview can render the thread the user already " +
      "has. It returns an id, never a message; reading the conversation " +
      "still goes through the threads and messages surfaces."
  },
  "projects.unassigned": {
    gap:
      "Lists the documents in no project. Same grouping surface as " +
      "`projects.documents`, other side of the same column."
  },
  "projects.update": { capability: "update_project" },
  "resources.create": {
    elsewhere:
      "One envelope over assets, timelines, storyboards and image " +
      "documents. Every kind behind it already has its own " +
      "capability; the envelope exists so an app widget can bind " +
      "without knowing which kind it holds."
  },
  "resources.delete": {
    elsewhere:
      "One envelope over assets, timelines, storyboards and image " +
      "documents. Every kind behind it already has its own " +
      "capability; the envelope exists so an app widget can bind " +
      "without knowing which kind it holds."
  },
  "resources.list": {
    elsewhere:
      "One envelope over assets, timelines, storyboards and image " +
      "documents. Every kind behind it already has its own " +
      "capability; the envelope exists so an app widget can bind " +
      "without knowing which kind it holds."
  },
  "resources.read": {
    elsewhere:
      "One envelope over assets, timelines, storyboards and image " +
      "documents. Every kind behind it already has its own " +
      "capability; the envelope exists so an app widget can bind " +
      "without knowing which kind it holds."
  },
  "resources.update": {
    elsewhere:
      "One envelope over assets, timelines, storyboards and image " +
      "documents. Every kind behind it already has its own " +
      "capability; the envelope exists so an app widget can bind " +
      "without knowing which kind it holds."
  },
  "scripts.create": { capability: "create_script" },
  "scripts.delete": { capability: "delete_script" },
  "scripts.get": { capability: "get_script" },
  "scripts.list": { capability: "list_scripts" },
  "scripts.update": { capability: "edit_script" },
  "search.query": { capability: "search" },
  "search.read": { capability: "search_read" },
  "search.rebuild": {
    withheld:
      "A rebuild clears the library index and embeds every item again, " +
      "which spends provider credit. It is a host maintenance operation."
  },
  "search.setup": {
    withheld:
      "Setup stores the user's library search settings, including the " +
      "embedding model and daily spend limit. That choice stays with the user."
  },
  "search.status": {
    elsewhere:
      "search reports the index mode and its pending and failed counts with " +
      "every result."
  },
  "segmentation.segment": { capability: "segment_image" },
  "settings.list": { capability: "list_settings" },
  "settings.providerCatalog": {
    elsewhere:
      "list_secrets exposes credential names and configured status; " +
      "list_models and list_provider_models expose provider discovery."
  },
  "settings.providerCredits": {
    elsewhere:
      "list_providers reports each provider's remaining credit, read with " +
      "the run's own provider instances."
  },
  "settings.history.get": {
    withheld:
      "Database size, retention policy, and cleanup status are host " +
      "administration details. A workflow run does not need them."
  },
  "settings.history.update": {
    withheld:
      "Changing retention can erase history after the run ends. Host data " +
      "lifecycle policy stays under direct user control."
  },
  "settings.history.cleanup": {
    withheld:
      "Cleanup irreversibly deletes workflow and run history. A sandboxed " +
      "run must not remove the record of prior execution."
  },
  "settings.history.compact": {
    withheld:
      "SQLite compaction takes a host-wide write lock and rewrites the " +
      "database file. It is an explicit host maintenance operation."
  },
  "settings.onepassword.connect": {
    withheld:
      "Browsing 1Password lists the user's vaults and items with the " +
      "desktop app's approval, and connecting signs the server in to " +
      "the user's 1Password account. Sandboxed code must not see or " +
      "change that account."
  },
  "settings.onepassword.disconnect": {
    withheld:
      "Browsing 1Password lists the user's vaults and items with the " +
      "desktop app's approval, and connecting signs the server in to " +
      "the user's 1Password account. Sandboxed code must not see or " +
      "change that account."
  },
  "settings.onepassword.fields": {
    withheld:
      "Browsing 1Password lists the user's vaults and items with the " +
      "desktop app's approval, and connecting signs the server in to " +
      "the user's 1Password account. Sandboxed code must not see or " +
      "change that account."
  },
  "settings.onepassword.items": {
    withheld:
      "Browsing 1Password lists the user's vaults and items with the " +
      "desktop app's approval, and connecting signs the server in to " +
      "the user's 1Password account. Sandboxed code must not see or " +
      "change that account."
  },
  "settings.onepassword.status": {
    withheld:
      "Browsing 1Password lists the user's vaults and items with the " +
      "desktop app's approval, and connecting signs the server in to " +
      "the user's 1Password account. Sandboxed code must not see or " +
      "change that account."
  },
  "settings.onepassword.vaults": {
    withheld:
      "Browsing 1Password lists the user's vaults and items with the " +
      "desktop app's approval, and connecting signs the server in to " +
      "the user's 1Password account. Sandboxed code must not see or " +
      "change that account."
  },
  "settings.secrets.delete": {
    withheld:
      "There is deliberately no way for sandboxed code to read or " +
      "write a credential value. request_secret asks the user for one " +
      "by name and never sees what they type; nodetool.secrets.get " +
      "reads only names the run declared."
  },
  "settings.secrets.get": {
    withheld:
      "There is deliberately no way for sandboxed code to read or " +
      "write a credential value. request_secret asks the user for one " +
      "by name and never sees what they type; nodetool.secrets.get " +
      "reads only names the run declared."
  },
  "settings.secrets.list": { capability: "list_secrets" },
  "settings.secrets.upsert": {
    withheld:
      "There is deliberately no way for sandboxed code to read or " +
      "write a credential value. request_secret asks the user for one " +
      "by name and never sees what they type; nodetool.secrets.get " +
      "reads only names the run declared."
  },
  "settings.secrets.validate": {
    withheld:
      "There is deliberately no way for sandboxed code to read or " +
      "write a credential value. request_secret asks the user for one " +
      "by name and never sees what they type; nodetool.secrets.get " +
      "reads only names the run declared."
  },
  "settings.toolPermissions.list": {
    withheld:
      "Tool permission rules decide which tools run without asking the " +
      "user. Sandboxed code must not read or change the rules that gate " +
      "its own actions."
  },
  "settings.toolPermissions.set": {
    withheld:
      "Tool permission rules decide which tools run without asking the " +
      "user. Sandboxed code must not read or change the rules that gate " +
      "its own actions."
  },
  "settings.update": { capability: "set_setting" },
  "skills.create": { capability: "create_skill" },
  "skills.delete": { capability: "delete_skill" },
  "skills.get": { capability: "load_skill" },
  "skills.list": { capability: "list_skills" },
  "skills.update": { capability: "update_skill" },
  "sketch.create": { capability: "create_sketch" },
  "sketch.delete": { capability: "delete_sketch" },
  "sketch.documentVersions.create": { capability: "create_sketch_version" },
  "sketch.documentVersions.delete": { capability: "delete_sketch_version" },
  "sketch.documentVersions.get": { capability: "get_sketch_version" },
  "sketch.documentVersions.list": { capability: "list_sketch_versions" },
  "sketch.documentVersions.restore": { capability: "restore_sketch_version" },
  "sketch.get": { capability: "get_sketch" },
  "sketch.layers.create": {
    elsewhere:
      "Per-layer generation takes and layer editing are the editor's " +
      "own surface; edit_sketch covers the document."
  },
  "sketch.layers.duplicate": {
    elsewhere:
      "Per-layer generation takes and layer editing are the editor's " +
      "own surface; edit_sketch covers the document."
  },
  "sketch.list": { capability: "list_sketches" },
  "sketch.update": { capability: "edit_sketch" },
  "sketch.versions.append": {
    elsewhere:
      "Per-layer generation takes and layer editing are the editor's " +
      "own surface; edit_sketch covers the document."
  },
  "sketch.versions.delete": {
    elsewhere:
      "Per-layer generation takes and layer editing are the editor's " +
      "own surface; edit_sketch covers the document."
  },
  "sketch.versions.list": {
    elsewhere:
      "Per-layer generation takes and layer editing are the editor's " +
      "own surface; edit_sketch covers the document."
  },
  "sketch.versions.setFavorite": {
    elsewhere:
      "Per-layer generation takes and layer editing are the editor's " +
      "own surface; edit_sketch covers the document."
  },
  "storage.allowance": {
    gap: "Storage use and the allowance show in the app; the agent has no capability that reads them."
  },
  "storage.files": {
    gap: "The storage view lists stored files and what holds them in the app; the agent has no capability for it."
  },
  "storage.erasePreview": {
    gap: "The storage view shows what refers to a file before an erase; the agent has no capability for it."
  },
  "storage.projectFileLists": {
    gap: "The app shows a project's Incomplete and erased lists; the agent has no capability that reads them."
  },
  "storage.erase": {
    withheld:
      "Erasing deletes a file's stored bytes for everyone who shares the " +
      "project, and nothing restores them. Only the owner decides that, in the app."
  },
  "storage.unerase": {
    gap: "Taking a file off the erased list is available in the app; the agent has no capability for it."
  },
  "storage.localPaths": {
    withheld:
      "An absolute host path is for a native client on the same machine " +
      "that reads the file in place. A run reads stored bytes through " +
      "read_asset and its workspace, never by host path."
  },
  "storage.signUrl": {
    withheld:
      "A signed URL grants whoever holds it direct object access, " +
      "outside every check in this table, for as long as it is valid. " +
      "read_asset returns the bytes to the run instead."
  },
  "transfers.open": {
    withheld:
      "A transfer publishes local documents and files into a cloud " +
      "project. Only a person sending from the desktop app starts one."
  },
  "transfers.commit": {
    withheld:
      "A commit replaces and deletes cloud documents on the person's " +
      "confirmation in the transfer review, which a run cannot give."
  },
  "transfers.status": {
    withheld: "Transfer state belongs to the desktop app that opened the transfer."
  },
  "transfers.cancel": {
    withheld: "Transfer state belongs to the desktop app that opened the transfer."
  },
  "receive.capture": {
    withheld:
      "A receive downloads a cloud project into a local project folder. " +
      "Only the desktop app that holds that folder starts one."
  },
  "receive.document": {
    withheld: "Revision sets belong to the desktop app that captured them."
  },
  "receive.release": {
    withheld: "Revision sets belong to the desktop app that captured them."
  },
  "textDocuments.references": {
    gap: "The editor lists the workflows that use a document. An agent finds them with list_workflows and get_workflow, and validate_workflow reports a deleted one."
  },
  "textDocuments.versions": { capability: "list_document_versions" },
  "textDocuments.version": {
    gap: "The agent reads the current document; a stored version's content has no read capability."
  },
  "textDocuments.createVersion": { capability: "create_document_version" },
  "textDocuments.renameVersion": { capability: "rename_document_version" },
  "textDocuments.deleteVersion": { capability: "delete_document_version" },
  "textDocuments.restore": { capability: "restore_document_version" },
  "textDocuments.import": { capability: "import_document" },
  "textDocuments.export": { capability: "export_document" },
  "textDocuments.importGoogleDoc": { capability: "import_google_doc" },
  "textDocuments.exportGoogleDoc": { capability: "export_google_doc" },
  "deletedDocuments.list": { capability: "list_deleted_documents" },
  "deletedDocuments.restore": { capability: "restore_deleted_document" },
  "deletedDocuments.endRestorePeriod": {
    withheld:
      "Ending the restore period destroys the kept copy for good. Only the " +
      "person decides that, in the app."
  },
  "games.create": { capability: "create_native_game" },
  "games.draftBeforeChange": {
    gap: "Agent-turn undo snapshots are available to the editor; the agent has no change-history read capability."
  },
  "games.draftChanges": {
    gap: "The editor lists draft change cards; the agent reads the current draft through get_native_game."
  },
  "games.example": {
    gap: "Reading a shipped game without installing it is available in the catalog UI but has no sandbox capability."
  },
  "games.examples": { capability: "list_example_games" },
  "games.get": { capability: "get_native_game" },
  "games.getDraft": { capability: "get_native_game" },
  "games.installAsset": {
    gap: "Installing an existing image asset is available in the editor, but the agent only installs staged candidates."
  },
  "games.installCandidate": { capability: "install_native_game_asset" },
  "games.installExample": { capability: "install_example_game" },
  "games.list": { capability: "list_native_games" },
  "games.listAll": { capability: "list_native_games" },
  "games.playSession": {
    withheld:
      "Mints a signed play link that serves the build without a session; anyone holding it can load the game until it expires, so a run may not hand one out."
  },
  "games.publish": { capability: "publish_native_game" },
  "games.restore": {
    elsewhere: "get_native_game reads an earlier revision and publish_native_game publishes it as a new revision."
  },
  "games.revisions": {
    gap: "The agent can read a known revision but cannot enumerate revisions yet."
  },
  "games.restoreDraft": {
    gap: "Restoring a revision to the draft is an editor action; the agent has no whole-revision restore capability."
  },
  "nativeGames.create": { capability: "native_cpp_game_create" },
  "nativeGames.get": { capability: "native_cpp_game_get" },
  "nativeGames.save": {
    elsewhere: "native_cpp_game_edit validates typed document operations and saves the resulting draft with revision CAS. Sandboxed code uses that operation instead of replacing a native document directly."
  },
  "games.rename": {
    gap: "The Game flow renames the game it built when the creator changed the name before a rebuild. No sandbox capability renames a game yet."
  },
  "games.saveDraft": { capability: "edit_native_game" },
  "games.saveDraftDocument": {
    elsewhere: "The editor saves a whole document only when its op batch is rejected or too large; edit_native_game saves agent edits as ops."
  },
  "games.previewAuthoring": { capability: "preview_native_game_authoring" },
  "games.applyAuthoring": { capability: "apply_native_game_authoring" },
  "games.assetBrowser": { capability: "browse_native_game_assets" },
  "games.generateAsset": {
    elsewhere: "generate_game_asset generates and stages the asset; install_native_game_asset binds a 3D candidate and edit_native_game binds sheet frames."
  },
  "games.installStagedCandidate": {
    elsewhere: "browse_native_game_assets with digest returns the binding and install_native_game_asset installs it."
  },
  "storyboards.composeClip": { elsewhere: "Media work of a range edit; edit_storyboard_clip_range runs it headlessly." },
  "storyboards.create": { capability: "create_storyboard" },
  "storyboards.delete": { capability: "delete_storyboard" },
  "storyboards.examples": {
    gap:
      "The shipped example boards, listed from disk. Workflow examples have " +
      "get_example_workflow; storyboards have no equivalent yet, so a run " +
      "that wants a directed board builds one with create_storyboard."
  },
  "storyboards.fitClipEdit": { elsewhere: "Media work of a range edit; edit_storyboard_clip_range runs it headlessly." },
  "storyboards.get": { capability: "get_storyboard" },
  "storyboards.installExample": {
    gap:
      "Installs a shipped board into the caller's own library — the same " +
      "row create_storyboard writes, from a file instead of an argument. " +
      "Worth a capability once something headless wants to start from one."
  },
  "storyboards.list": { capability: "list_storyboards" },
  "storyboards.stylePresets": {
    gap:
      "Seeds the shipped style presets into the caller's own library, then " +
      "lists them. Reading them back is already reachable — they are " +
      "`style` entities, which list_entities returns — but the seeding half " +
      "has no headless trigger, so on an account whose editor has never " +
      "opened the look step a run finds no presets to apply. A capability " +
      "here, or seeding from list_entities, would close it."
  },
  "storyboards.update": { capability: "edit_storyboard" },
  "sync.capabilities": {
    withheld:
      "Protocol and schema versions steer a client that keeps its own copy " +
      "of a document. A run writes through capabilities that follow the " +
      "server's own versions."
  },
  "memories.delete": { capability: "memory_delete" },
  "errorTraces.list": { capability: "list_error_traces" },
  "errorTraces.summary": { capability: "list_error_traces" },
  "errorTraces.get": { capability: "get_error_trace" },
  "errorTraces.report": { capability: "export_error_report" },
  "errorTraces.capture": {
    withheld:
      "Records a client crash as the app's own failure. A run that could " +
      "write one could plant traces that send a debugging agent or a bug " +
      "report after a failure that never happened."
  },
  "errorTraces.ingest": {
    withheld:
      "The receiving end of another install's sync, authenticated by an " +
      "access token. A run has no traces of its own to push, and writing " +
      "here would plant records under the user's id."
  },
  "bugReports.submit": {
    withheld:
      "Files a bug report with the NodeTool team in the user's name. A run " +
      "that could send one could put words in the user's mouth and upload " +
      "data they never reviewed."
  },
  "memories.list": { capability: "memory_list" },
  "memories.search": { capability: "memory_search" },
  "threads.create": {
    withheld:
      "Creating chat history is not a sandbox capability. Runs may read " +
      "threads for context, while the chat module remains read-only so a " +
      "run cannot create or alter transcript records outside its turn."
  },
  "threads.delete": {
    withheld:
      "Chat history is the record of what a run was asked to do and " +
      "what it did. A run that could rewrite or delete a conversation " +
      "could erase the evidence of its own behaviour, so the threads " +
      "module is read-only by design — see capabilities/threads.ts."
  },
  "threads.get": { capability: "get_thread" },
  "threads.list": { capability: "list_threads" },
  "threads.summarize": {
    withheld:
      "Chat history is the record of what a run was asked to do and " +
      "what it did. A run that could rewrite or delete a conversation " +
      "could erase the evidence of its own behaviour, so the threads " +
      "module is read-only by design — see capabilities/threads.ts."
  },
  "threads.update": {
    withheld:
      "Chat history is the record of what a run was asked to do and " +
      "what it did. A run that could rewrite or delete a conversation " +
      "could erase the evidence of its own behaviour, so the threads " +
      "module is read-only by design — see capabilities/threads.ts."
  },
  "timeline.applyTools": {
    elsewhere:
      "edit_timeline runs the same shared tool calls on the stored timeline."
  },
  "timeline.blockout.addModel": {
    elsewhere:
      "edit_model3d runs add_model on the set's 3D model."
  },
  "timeline.blockout.createSet": {
    elsewhere:
      "create_model3d builds the set and edit_timeline places its clip."
  },
  "timeline.blockout.forShot": {
    elsewhere:
      "get_timeline returns the shot's clips, and render_model3d renders the set they reference."
  },
  "timeline.blockout.renderReference": {
    elsewhere:
      "render_model3d renders the set and edit_timeline links the reference to the shot."
  },
  "timeline.clips.create": {
    elsewhere:
      "edit_timeline applies clip operations to the document."
  },
  "timeline.code.detach": { capability: "detach_timeline_code" },
  "timeline.code.get": { capability: "get_timeline_code" },
  "timeline.code.rebake": { capability: "rebake_timeline_code" },
  "timeline.code.set": { capability: "set_timeline_code" },
  "timeline.create": { capability: "assemble_script_timeline" },
  "timeline.delete": { capability: "delete_timeline" },
  "timeline.examples": { capability: "list_example_timelines" },
  "timeline.get": { capability: "get_timeline" },
  "timeline.installExample": {
    gap:
      "Copies a shipped timeline into the caller's library. Headless runs " +
      "can build their own timeline with assemble_script_timeline and edit_timeline."
  },
  "timeline.list": { capability: "list_timelines" },
  "timeline.stepPatternFolders.delete": {
    elsewhere:
      "edit_timeline runs delete_step_pattern_folder on the server step pattern library."
  },
  "timeline.stepPatternFolders.rename": {
    elsewhere:
      "edit_timeline runs rename_step_pattern_folder on the server step pattern library."
  },
  "timeline.update": { capability: "edit_timeline" },
  "timeline.versions.create": { capability: "create_timeline_version" },
  "timeline.versions.delete": { capability: "delete_timeline_version" },
  "timeline.versions.get": { capability: "get_timeline_version" },
  "timeline.versions.list": { capability: "list_timeline_versions" },
  "timeline.versions.restore": { capability: "restore_timeline_version" },
  "triggers.fire": {
    elsewhere:
      "run_workflow and start_background_job start a run directly."
  },
  "triggers.listByWorkflow": {
    withheld:
      "The registration projection carries the webhook token and " +
      "secret, so reading it hands the guest a credential."
  },
  "users.create": {
    withheld:
      "Account administration reaches every tenant on the install, " +
      "not the caller's own rows."
  },
  "users.list": {
    withheld:
      "Account administration reaches every tenant on the install, " +
      "not the caller's own rows."
  },
  "users.remove": {
    withheld:
      "Account administration reaches every tenant on the install, " +
      "not the caller's own rows."
  },
  "users.resetToken": {
    withheld:
      "Account administration reaches every tenant on the install, " +
      "not the caller's own rows."
  },
  "worker.apiKeyStatus": {
    withheld:
      "Provisioning and terminating compute, and reading the API key " +
      "a worker authenticates with. Host control, not the caller's " +
      "data."
  },
  "worker.attach": {
    withheld:
      "Provisioning and terminating compute, and reading the API key " +
      "a worker authenticates with. Host control, not the caller's " +
      "data."
  },
  "worker.comfyPresets": {
    withheld:
      "Worker provisioning presets are host configuration for starting " +
      "compute, not a sandbox capability."
  },
  "worker.detach": {
    withheld:
      "Provisioning and terminating compute, and reading the API key " +
      "a worker authenticates with. Host control, not the caller's " +
      "data."
  },
  "worker.gpuAvailability": {
    withheld:
      "GPU stock is read with the host's RunPod API key for starting " +
      "compute, not a sandbox capability."
  },
  "worker.health": {
    withheld:
      "Provisioning and terminating compute, and reading the API key " +
      "a worker authenticates with. Host control, not the caller's " +
      "data."
  },
  "worker.instances.list": { capability: "list_workers" },
  "worker.profiles.create": {
    withheld:
      "Provisioning and terminating compute, and reading the API key " +
      "a worker authenticates with. Host control, not the caller's " +
      "data."
  },
  "worker.profiles.delete": {
    withheld:
      "Provisioning and terminating compute, and reading the API key " +
      "a worker authenticates with. Host control, not the caller's " +
      "data."
  },
  "worker.profiles.list": {
    withheld:
      "Provisioning and terminating compute, and reading the API key " +
      "a worker authenticates with. Host control, not the caller's " +
      "data."
  },
  "worker.provision": {
    withheld:
      "Provisioning and terminating compute, and reading the API key " +
      "a worker authenticates with. Host control, not the caller's " +
      "data."
  },
  "worker.reconcile": {
    withheld:
      "Provisioning and terminating compute, and reading the API key " +
      "a worker authenticates with. Host control, not the caller's " +
      "data."
  },
  "worker.resume": {
    withheld:
      "Provisioning and terminating compute, and reading the API key " +
      "a worker authenticates with. Host control, not the caller's " +
      "data."
  },
  "worker.startComfyPreset": {
    withheld:
      "Starting a preset provisions compute and is restricted to local " +
      "host control."
  },
  "worker.stop": { capability: "stop_worker" },
  "worker.stopAll": {
    withheld:
      "Provisioning and terminating compute, and reading the API key " +
      "a worker authenticates with. Host control, not the caller's " +
      "data."
  },
  "worker.terminate": {
    withheld:
      "Provisioning and terminating compute, and reading the API key " +
      "a worker authenticates with. Host control, not the caller's " +
      "data."
  },
  "workflows.autosave": {
    elsewhere:
      "update_workflow writes a graph; autosave is the editor's " +
      "debounced path."
  },
  "workflows.create": { capability: "create_workflow" },
  "workflows.delete": { capability: "delete_workflow" },
  "workflows.examples": { capability: "get_example_workflow" },
  "workflows.exportScript": {
    gap:
      "No capability converts a workflow into a script yet. Sandboxed code " +
      "can read the graph with get_workflow and call its nodes through " +
      "@nodetool-ai/sandbox-flow itself."
  },
  "workflows.get": { capability: "get_workflow" },
  "workflows.list": { capability: "list_workflows" },
  "workflows.recipes": {
    gap:
      "The shipped recipe chains: which example workflows to run, in what " +
      "order, and what each hands the next. A run reaches any single step " +
      "through get_example_workflow; the ordering and the outcome each chain " +
      "names have no capability yet."
  },
  "workflows.public.get": {
    elsewhere:
      "get_workflow resolves a public workflow by id."
  },
  "workflows.public.list": {
    elsewhere:
      "list_workflows and get_example_workflow cover discovery."
  },
  "workflows.sharing.accept": {
    withheld:
      "Sharing grants named people and link holders access to a " +
      "workflow. set_workflow_access is the one publishing decision " +
      "exposed, and it is classified `external` so the gate asks; " +
      "handing access to a *particular* account is a step further and " +
      "stays with the user."
  },
  "workflows.sharing.createLink": {
    withheld:
      "Sharing grants named people and link holders access to a " +
      "workflow. set_workflow_access is the one publishing decision " +
      "exposed, and it is classified `external` so the gate asks; " +
      "handing access to a *particular* account is a step further and " +
      "stays with the user."
  },
  "workflows.sharing.duplicatePublic": {
    withheld:
      "Copies a workflow from a link someone else published into the " +
      "caller's workflows. The token is a credential the user was handed, " +
      "and redeeming it is the user's decision, not a run's."
  },
  "workflows.sharing.get": {
    withheld:
      "Sharing grants named people and link holders access to a " +
      "workflow. set_workflow_access is the one publishing decision " +
      "exposed, and it is classified `external` so the gate asks; " +
      "handing access to a *particular* account is a step further and " +
      "stays with the user."
  },
  "workflows.sharing.invite": {
    withheld:
      "Sharing grants named people and link holders access to a " +
      "workflow. Handing access to a *particular* account is the " +
      "user's decision."
  },
  "workflows.sharing.removeCollaborator": {
    withheld:
      "Sharing grants named people and link holders access to a " +
      "workflow. set_workflow_access is the one publishing decision " +
      "exposed, and it is classified `external` so the gate asks; " +
      "handing access to a *particular* account is a step further and " +
      "stays with the user."
  },
  "workflows.sharing.revokeLink": {
    withheld:
      "Sharing grants named people and link holders access to a " +
      "workflow. set_workflow_access is the one publishing decision " +
      "exposed, and it is classified `external` so the gate asks; " +
      "handing access to a *particular* account is a step further and " +
      "stays with the user."
  },
  "workflows.sharing.setRole": {
    withheld:
      "Sharing grants named people and link holders access to a " +
      "workflow. set_workflow_access is the one publishing decision " +
      "exposed, and it is classified `external` so the gate asks; " +
      "handing access to a *particular* account is a step further and " +
      "stays with the user."
  },
  "workflows.sharing.access": {
    withheld:
      "Reports the caller's own role and options on a shared " +
      "workflow, with the grants they come from. A run acts on the " +
      "workflows its own user owns, so there is nothing to ask."
  },
  "workflows.sharing.setLinkOptions": {
    withheld:
      "Sharing grants named people and link holders access to a " +
      "workflow. Handing access to a *particular* account is the " +
      "user's decision."
  },
  "workflows.sharing.setInvitationOptions": {
    withheld:
      "Sharing grants named people and link holders access to a " +
      "workflow. Handing access to a *particular* account is the " +
      "user's decision."
  },
  "workflows.sharing.dismissNotice": {
    withheld:
      "Dismisses a notice shown to the owner in the share dialog. " +
      "It is the owner's acknowledgement, not a run's."
  },
  "workflows.sharing.sharedWithMe": {
    withheld:
      "Sharing grants named people and link holders access to a " +
      "workflow. set_workflow_access is the one publishing decision " +
      "exposed, and it is classified `external` so the gate asks; " +
      "handing access to a *particular* account is a step further and " +
      "stays with the user."
  },
  "workflows.terminalOutputs": {
    elsewhere:
      "get_workflow carries the graph the outputs are read from."
  },
  "workflows.update": { capability: "update_workflow" },
  "workflows.versions.create": { capability: "create_workflow_version" },
  "workflows.versions.delete": { capability: "delete_workflow_version" },
  "workflows.versions.list": { capability: "list_workflow_versions" },
  "workflows.versions.restore": { capability: "restore_workflow_version" },
  "workspace.list": {
    withheld:
      "A workspace names an absolute path on the host filesystem, so " +
      "creating one and listing it is arbitrary host-path read. The " +
      "sandbox has its own workspace API, contained to the run's " +
      "directory, which is the point of it."
  },
  "workspace.listFiles": {
    withheld:
      "A workspace names an absolute path on the host filesystem, so " +
      "creating one and listing it is arbitrary host-path read. The " +
      "sandbox has its own workspace API, contained to the run's " +
      "directory, which is the point of it."
  },
  "workspace.readFile": {
    withheld:
      "A workspace names an absolute path on the host filesystem, so " +
      "reading a file out of one is host-path read. The sandbox has its " +
      "own workspace API, contained to the run's directory, which is the " +
      "point of it."
  },
  "workspace.writeFile": {
    withheld:
      "A workspace names an absolute path on the host filesystem, so " +
      "writing a file into one is host-path write. The sandbox has its " +
      "own workspace API, contained to the run's directory, which is the " +
      "point of it."
  },
};
