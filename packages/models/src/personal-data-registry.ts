/**
 * The personal-data registry — one row per database table, and what happens to
 * it when a person exercises Art. 17 (erasure) or Art. 20 (portability).
 *
 * This file is the policy document. Someone answering a regulator should be
 * able to read it top to bottom and explain the whole disposition of the
 * database without opening another file: which tables hold personal data, how
 * the person is reached in each, what is deleted, what is kept and under which
 * lawful basis, and what is deliberately withheld from an export.
 *
 * It is a registry rather than a hand-written delete list for the reason
 * hand-written delete lists always rot: nobody remembers to add the table.
 * Three things keep it honest, and all three live in
 * `tests/personal-data-audit.test.ts`:
 *
 * 1. Every table exported from `src/schema/index.ts` must appear here exactly
 *    once. A new table with no entry fails the audit with its name.
 * 2. A table that has a `user_id` column must be reached directly by it and
 *    must not be classified `not-personal`. Adding a user-keyed table and
 *    filing it as infrastructure fails.
 * 3. Every actionable entry must be wired into `ERASURE_HANDLERS` and, when
 *    `exported` is true, into `EXPORT_HANDLERS` in `personal-data.ts`. An
 *    entry added here and never implemented fails.
 *
 * The audit asserts it *found* tables before it asserts anything about them,
 * so a broken schema walk cannot pass by matching nothing.
 *
 * Modelled on `PACKAGE_RUNTIME_ASSETS` (`@nodetool-ai/config`) and the URL
 * egress inventory (`packages/runtime/tests/url-egress-inventory.ts`), which
 * are the two registries in this repo that already work this way.
 */

/**
 * What erasure does to a table. Erasure is not uniformly "delete the row" —
 * a billing record has to survive its statutory accounting period, and the
 * consent log is our own proof that consent was given.
 */
export type PersonalDataDisposition =
  /** Remove the rows. The default for content a person authored or generated. */
  | "delete"
  /** Keep the row, null the columns that carry personal content. */
  | "redact"
  /** Keep the row intact under a lawful basis that outlives the request. */
  | "retain"
  /** Keep the row, replace the identifiers so it no longer names a person. */
  | "anonymize"
  /** No personal data. Nothing to erase, nothing to export. */
  | "not-personal";

/**
 * How the person is reached from the table.
 *
 * `direct` names the column carrying the user id — usually `user_id`, but
 * `nodetool_workflow_shares` calls it `created_by`. `indirect` means the row
 * is only reachable through a join, which is exactly the case a naive
 * `WHERE user_id = ?` sweep silently misses.
 */
export type PersonalDataReach =
  | { readonly kind: "direct"; readonly column: string }
  | {
      readonly kind: "indirect";
      /** The column joined on, e.g. "run_id". */
      readonly column: string;
      /** The user-keyed table it resolves against, e.g. "nodetool_jobs". */
      readonly parent: string;
    }
  | { readonly kind: "none" };

export interface PersonalDataEntry {
  /** Physical table name, as `getTableName()` reports it. */
  readonly table: string;
  /** The `src/schema/index.ts` export the audit resolves the table through. */
  readonly schemaExport: string;
  readonly disposition: PersonalDataDisposition;
  readonly reach: PersonalDataReach;
  /**
   * Columns nulled by a `redact`. Required for that disposition, rejected for
   * every other one, and each name is checked against the live schema.
   */
  readonly redactedColumns?: readonly string[];
  /**
   * Columns replaced by a placeholder in an Art. 20 export. Credential
   * material: a ciphertext, a hash, a bearer token. The column is still
   * *listed*, so the person can see the record exists — its value never
   * leaves the process.
   */
  readonly withheldColumns?: readonly string[];
  /** False when the table contributes nothing to an Art. 20 export. */
  readonly exported: boolean;
  /** Why this disposition, in a sentence a non-engineer can check. */
  readonly justification: string;
}

/**
 * The placeholder an export writes in place of a withheld column's value.
 * Distinct from `null`, which would misrepresent an absent value as stored.
 */
export const WITHHELD_VALUE = "[withheld: credential material]";

export const PERSONAL_DATA_REGISTRY: readonly PersonalDataEntry[] = [
  {
    table: "resource_change_outbox",
    schemaExport: "resourceChangeOutbox",
    disposition: "delete",
    reach: { kind: "none" },
    exported: false,
    justification:
      "Temporary delivery copies of document edits, including personal content. Erasure matches payload.owner_user_id inside the JSON envelope. The active transport also sweeps expired rows after a minute. Exports include the source documents instead of these delivery copies."
  },
  // ── Identity, credentials and consent ──────────────────────────────

  {
    table: "access_tokens",
    schemaExport: "accessTokens",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    withheldColumns: ["secret_hash"],
    exported: true,
    justification:
      "API tokens the person minted. Deleted so no credential outlives the account. The hash is a credential verifier, not information about the person, so the export lists the token and withholds the hash."
  },
  {
    table: "nodetool_user_accounts",
    schemaExport: "userAccounts",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "The directory row a self-hosted server keeps for each person who signed in: email, display name, identity-provider groups, role, status and sign-in times. Deleted with the account. A later sign-in creates a fresh row."
  },
  {
    table: "nodetool_user_quotas",
    schemaExport: "userQuotas",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "The token and media limits an admin of a self-hosted server set for this person. Deleted with the account, so a later sign-in gets the server default."
  },
  {
    table: "nodetool_user_permissions",
    schemaExport: "userPermissions",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "The permission flags an admin of a self-hosted server set for this person. Deleted with the account, so a later sign-in gets the server default."
  },
  {
    table: "external_identities",
    schemaExport: "externalIdentities",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "The link between this account and a Google/GitHub identity. It identifies the person at a third party, so it goes; the export tells them which providers were linked."
  },
  {
    table: "nodetool_oauth_credentials",
    schemaExport: "oauthCredentials",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    withheldColumns: ["encrypted_access_token", "encrypted_refresh_token"],
    exported: true,
    justification:
      "Access to the person's third-party accounts. Deleted outright. The export names the provider, account and scope so they can revoke on the other side, but never the tokens — decrypting them into a downloadable file would create a fresh copy of a live credential."
  },
  {
    table: "nodetool_mcp_connections",
    schemaExport: "mcpConnections",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    withheldColumns: [
      "encrypted_access_token",
      "encrypted_refresh_token",
      "encrypted_client_registration"
    ],
    exported: true,
    justification:
      "Per-user OAuth 2.1 connections to external MCP servers (resource, issuer, account label, consent flags). Deleted outright with the account; exported with encrypted tokens and client registration withheld."
  },
  {
    table: "nodetool_secrets",
    schemaExport: "secrets",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    withheldColumns: ["encrypted_value"],
    exported: true,
    justification:
      "Provider API keys, encrypted at rest under the master key (see `Secret.getDecryptedValue`). The export lists which keys existed by name and description — that is the portable fact — and withholds the ciphertext."
  },
  {
    table: "mcp_oauth_grants",
    schemaExport: "mcpOauthGrants",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    withheldColumns: ["revocation_handle_hash"],
    exported: true,
    justification:
      "One row per MCP client the person consented to, and one per signed-in device of the desktop apps. Deleted with the account; exported because the consent record is theirs and shows what each client or device was allowed to reach. The revocation handle's hash is withheld as credential material."
  },
  {
    table: "oauth_pending_entries",
    schemaExport: "oauthPendingEntries",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: false,
    justification:
      "An authorize request waiting on the consent page, or an authorization code waiting for its exchange; a code row names the user who approved it. Every row is deleted at most 10 minutes after it was written anyway. Deleted with the account so a code in flight cannot be redeemed after it. Not exported: it is a credential in flight."
  },
  {
    table: "mcp_oauth_tokens",
    schemaExport: "mcpOauthTokens",
    disposition: "delete",
    reach: { kind: "indirect", column: "grant_id", parent: "mcp_oauth_grants" },
    exported: false,
    justification:
      "Access and refresh tokens hanging off a grant. No user_id of its own — a sweep keyed on user_id leaves live tokens behind after the grant is gone, so it is deleted by grant id first. Not exported: every column is a hash, an expiry or a rotation pointer, which tells the person nothing and hands an attacker the shape of the credential chain."
  },
  {
    table: "mcp_oauth_clients",
    schemaExport: "mcpOauthClients",
    disposition: "not-personal",
    reach: { kind: "none" },
    exported: false,
    justification:
      "A dynamically registered OAuth client (RFC 7591): name plus redirect URIs, with no owner column. The registration is shared — several people can consent to the same client — so deleting it on one person's request would break other people's grants. Their personal half is `mcp_oauth_grants`, which is deleted."
  },
  {
    table: "nodetool_user_events",
    schemaExport: "userEvents",
    disposition: "retain",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "The privacy audit log. Erasure deletes the operational half (sign-ins, token issuance, delete/share audit rows) and keeps the types in `NEVER_PRUNED_USER_EVENT_TYPES` — consent, terms and the data-subject-request rows — for the same reason `pruneUserEvents` refuses to age them out: Art. 7(1) requires being able to demonstrate consent was given, and the DSR rows are our own evidence that the request was received and answered. Deleting them would destroy the proof that this erasure happened. `purgeComplianceEvidence` overrides it for a closed account with legal sign-off."
  },

  // ── Billing and accounting ─────────────────────────────────────────

  {
    table: "nodetool_predictions",
    schemaExport: "predictions",
    disposition: "redact",
    reach: { kind: "direct", column: "user_id" },
    redactedColumns: ["parameters", "metadata", "logs"],
    exported: true,
    justification:
      "The billing ledger for model calls: cost, tokens, provider, model, unit price. Those columns are accounting records kept under Art. 17(3)(b) for the statutory retention period, so the row survives. `parameters`, `metadata` and `logs` carry prompt text and provider payloads and have no accounting purpose, so they are nulled. This is the same redaction the retention sweep performs; erasure reuses `cleanupStorage` rather than re-deriving it."
  },
  {
    table: "nodetool_generation_attempts",
    schemaExport: "generationAttempts",
    disposition: "delete",
    reach: {
      kind: "indirect",
      column: "generation_id",
      parent: "nodetool_predictions"
    },
    exported: false,
    justification:
      "Provider submission and recovery state for one generation, including endpoint payloads and encrypted callback credentials. It is deleted through the person's prediction and omitted from portability exports because the portable generation inputs and assets are already represented by the redacted prediction and asset records."
  },
  {
    table: "nodetool_generation_outputs",
    schemaExport: "generationOutputs",
    disposition: "delete",
    reach: {
      kind: "indirect",
      column: "generation_id",
      parent: "nodetool_predictions"
    },
    exported: false,
    justification:
      "Durable staging records for generated media and structured provider output. They are deleted through the person's prediction and omitted from portability exports because saved media is exported through the asset registry."
  },
  {
    table: "nodetool_generation_attachments",
    schemaExport: "generationAttachments",
    disposition: "delete",
    reach: {
      kind: "indirect",
      column: "generation_id",
      parent: "nodetool_predictions"
    },
    exported: false,
    justification:
      "Delivery state linking a generated output to the person's storyboard or other destination. It is deleted through the person's prediction and adds no portable content beyond the destination and asset records."
  },
  {
    table: "nodetool_generation_webhook_deliveries",
    schemaExport: "generationWebhookDeliveries",
    disposition: "delete",
    reach: {
      kind: "indirect",
      column: "generation_id",
      parent: "nodetool_predictions"
    },
    exported: false,
    justification:
      "Raw signed provider callbacks and their processing state can contain generated output and provider identifiers. They are deleted through the person's prediction and are operational delivery records rather than portable user content."
  },
  {
    table: "nodetool_credit_reservations",
    schemaExport: "creditReservations",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: false,
    justification:
      "Temporary estimates for active requests expire automatically and are removed with the account. Predictions record actual charges."
  },
  {
    table: "nodetool_credit_ledger",
    schemaExport: "creditLedger",
    disposition: "retain",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "Double-entry balance movements. An accounting record under Art. 17(3)(b); removing entries would leave the balance unreconcilable. Every column is an amount, a kind, a period key or a timestamp — there is no free text to redact, so the row is kept whole."
  },
  {
    table: "nodetool_user_subscriptions",
    schemaExport: "userSubscriptions",
    disposition: "retain",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "Which plan the account was on and its status. Contract and accounting evidence, retained on the same basis as the ledger it explains. Plan id and status are not content."
  },

  // ── Workflows and the graph editor ─────────────────────────────────

  {
    table: "nodetool_workflows",
    schemaExport: "workflows",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "The person's authored graphs. Their content, deleted on request and exported in full."
  },
  {
    table: "nodetool_workflow_versions",
    schemaExport: "workflowVersions",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "Version history of those graphs. Same content, older revisions — the copy the retention sweep prunes on a timer is deleted outright here."
  },
  {
    table: "nodetool_workflow_collaborators",
    schemaExport: "workflowCollaborators",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "Membership rows, in both directions. Erasure removes the rows where this person is the collaborator, and also the rows on this person's own workflows — those name *other* people and must not be left pointing at a deleted graph. The export is deliberately narrower: only rows whose user_id is the subject, because the other rows are other people's memberships and are not this person's to receive."
  },
  {
    table: "nodetool_document_collaborators",
    schemaExport: "documentCollaborators",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "Membership rows on shared storyboards, scripts, timelines, sketches, apps and JS scripts. Erasure removes the rows where this person is the collaborator and the rows on this person's own documents, found by `invited_by` because only an owner mints the links a grant comes from. The export holds only rows whose user_id is the subject, since the rest are other people's memberships."
  },
  {
    table: "nodetool_document_shares",
    schemaExport: "documentShares",
    disposition: "delete",
    reach: { kind: "direct", column: "created_by" },
    withheldColumns: ["token"],
    exported: true,
    justification:
      "Share links on this person's documents. The owner is `created_by`. `token` is a live bearer credential and is withheld from the export."
  },
  {
    table: "nodetool_share_role_limits",
    schemaExport: "shareRoleLimits",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "The most a share link may grant a person on a document or workflow, left by the owner lowering their role or removing them. Erasure removes the rows naming this person and the rows this person set as an owner (`set_by`), since those point at documents about to be deleted. The export holds only rows whose user_id is the subject."
  },
  {
    table: "nodetool_workflow_shares",
    schemaExport: "workflowShares",
    disposition: "delete",
    reach: { kind: "direct", column: "created_by" },
    withheldColumns: ["token"],
    exported: true,
    justification:
      "Public share links. No `user_id` column — the owner is `created_by`, which a user_id sweep misses, leaving live share tokens for deleted workflows. Erasure deletes both by `created_by` and by the workflow ids being deleted. `token` is a live bearer credential and is withheld from the export."
  },

  {
    table: "nodetool_document_refs",
    schemaExport: "documentRefs",
    disposition: "not-personal",
    reach: { kind: "none" },
    exported: false,
    justification:
      "Reference sets: which asset ids a document's content refers to, by scope and version. Rows hold a document kind, a document id and an asset id, and no column names a person. They are deleted with their document."
  },
  {
    table: "nodetool_document_ref_sets",
    schemaExport: "documentRefSets",
    disposition: "not-personal",
    reach: { kind: "none" },
    exported: false,
    justification:
      "One row per stored reference set: the document, the version and the hash of the content the set was computed from. No column names a person."
  },
  {
    table: "nodetool_document_admitted_files",
    schemaExport: "documentAdmittedFiles",
    disposition: "not-personal",
    reach: { kind: "none" },
    exported: false,
    justification:
      "Asset ids the attach rule admitted into a document. The admitting person is deliberately not recorded, so the rows hold only a document and an asset id."
  },
  {
    table: "document_mutations",
    schemaExport: "documentMutations",
    disposition: "not-personal",
    reach: { kind: "none" },
    exported: false,
    justification:
      "Results of recent document saves: a document kind and id, a random mutation id, the revision and the names of dropped input fields. No column names a person, and rows expire after 24 hours."
  },
  {
    table: "document_undo_entries",
    schemaExport: "documentUndoEntries",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: false,
    justification:
      "Shared live undo/redo stack entries for documents owned by this person, holding forward and inverse edit payloads and actor attribution. Deleted with the account; not exported because the current documents and version snapshots carry the portable content."
  },
  {
    table: "document_revision_deltas",
    schemaExport: "documentRevisionDeltas",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: false,
    justification:
      "Short-lived append-only catch-up delta log for documents owned by this person, bounded to the newest 64 revisions per document. Deleted with the account; not exported because it is operational sync state derived from the exported documents."
  },

  // ── Runs, jobs and their exhaust ───────────────────────────────────

  {
    table: "nodetool_jobs",
    schemaExport: "jobs",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "Run records: the graph as executed, its parameters, logs and errors. The person's own activity, deleted and exported."
  },
  {
    table: "run_events",
    schemaExport: "runEvents",
    disposition: "delete",
    reach: { kind: "indirect", column: "run_id", parent: "nodetool_jobs" },
    exported: true,
    justification:
      "Per-node event payloads — the inputs a person typed and the outputs a model produced, at full fidelity. The heaviest personal-data surface in the database and it has no user_id: it is reached by `run_id` against `nodetool_jobs`. Deleted before the jobs it hangs off, or the join that finds it is gone."
  },
  {
    table: "run_inbox_messages",
    schemaExport: "runInboxMessages",
    disposition: "delete",
    reach: { kind: "indirect", column: "run_id", parent: "nodetool_jobs" },
    exported: false,
    justification:
      "The queue a running graph pulls messages from; `payload_json` can hold user content. Deleted by run id for the same reason as `run_events`. Not exported: it is transport state with claim leases and worker ids, and the content it carried is already in `run_events` in its delivered form."
  },
  {
    table: "trigger_inputs",
    schemaExport: "triggerInputs",
    disposition: "delete",
    reach: { kind: "indirect", column: "run_id", parent: "nodetool_jobs" },
    exported: true,
    justification:
      "The payload that started a run — an inbound webhook body, a polled item. Personal data supplied by or about the person, reached by `run_id`. Exported because it is data they provided."
  },
  {
    table: "trigger_registrations",
    schemaExport: "triggerRegistrations",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "Standing triggers the person configured. Deleted, or a deleted account keeps firing runs. Exported so they can rebuild them elsewhere."
  },

  // ── Assets, chat and documents ─────────────────────────────────────

  {
    table: "nodetool_assets",
    schemaExport: "assets",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "Rows describing stored files. The bytes are a second surface: objects live under the `<user_id>/` key prefix and are removed through the injected `ErasureObjectStore`, because deleting the row without the blob leaves the media readable by anyone holding a URL. The export carries the metadata; the bytes are delivered as files, not inlined."
  },
  {
    table: "nodetool_threads",
    schemaExport: "threads",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "Chat threads the person started. Deleted with the messages inside them; a thread row left behind names a conversation that no longer exists."
  },
  {
    table: "nodetool_messages",
    schemaExport: "messages",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "Chat messages, including everything they typed and every model reply. Their content in the most direct sense."
  },
  {
    table: "nodetool_memories",
    schemaExport: "memories",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "Facts the agent retained about the person across sessions. Exactly the profile Art. 17 exists for."
  },
  {
    table: "nodetool_run_spans", schemaExport: "runSpans", disposition: "delete",
    reach: { kind: "direct", column: "user_id" }, exported: true,
    justification: "Owner-scoped execution spans with separately pruned prompts, responses, tool payloads, and logs. Exported to the owner and erased with the account."
  },
  {
    table: "nodetool_run_traces", schemaExport: "runTraces", disposition: "delete",
    reach: { kind: "direct", column: "user_id" }, exported: true,
    justification: "The owner's registered app runs, workflow jobs, and chat turns. Contains execution metadata and content availability, and is erased with the account."
  },
  {
    table: "nodetool_error_traces",
    schemaExport: "errorTraces",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "Redacted error traces from the person's own runs and requests. They are diagnostics about the person's activity with no lawful basis to outlive the account, and the 30-day retention sweep removes them anyway."
  },
  {
    table: "nodetool_bug_reports",
    schemaExport: "bugReports",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "Bug reports the person wrote and the data they chose to attach. Their own words about their own activity, with no reason to outlive the account. The attached zip sits under their storage prefix and goes with the object sweep."
  },
  {
    table: "nodetool_settings",
    schemaExport: "appSettings",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "Per-user preferences. Not sensitive, but keyed to the person and with no reason to outlive them."
  },
  {
    table: "nodetool_workspaces",
    schemaExport: "workspaces",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "Named workspace roots. The row is a pointer; the files under it are removed with the rest of the person's objects."
  },
  {
    table: "projects",
    schemaExport: "projects",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "The person's project folders — the container the documents, scripts and storyboards below hang off. Deleted after them, so nothing is orphaned."
  },
  {
    table: "games",
    schemaExport: "games",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "Game records name the person's authored source and current revision. Delete the row on erasure and include it in their data export."
  },
  {
    table: "game_draft_changes",
    schemaExport: "gameDraftChanges",
    disposition: "delete",
    reach: { kind: "indirect", column: "game_id", parent: "games" },
    exported: true,
    justification:
      "Draft change operations and chat provenance belong to the game author. Erase and export them through the owned game."
  },
  {
    table: "game_revision_messages",
    schemaExport: "gameRevisionMessages",
    disposition: "delete",
    reach: { kind: "indirect", column: "game_id", parent: "games" },
    exported: true,
    justification:
      "Published revision messages are authored game content. Erase and export them through the owned game."
  },
  {
    table: "skills",
    schemaExport: "skills",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification: "Skill documents the person wrote, content and all."
  },
  {
    table: "scripts",
    schemaExport: "scripts",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification: "Screenplay documents the person authored."
  },
  {
    table: "storyboards",
    schemaExport: "storyboards",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification: "Storyboard documents the person authored."
  },
  {
    table: "js_scripts",
    schemaExport: "jsScripts",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "JavaScript documents the person wrote. Authored content, deleted on request and exported in full."
  },
  {
    table: "js_script_versions",
    schemaExport: "jsScriptVersions",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "Revision history of those JavaScript documents. Same content, older revisions, deleted with the document rather than left behind by the cascade."
  },
  {
    table: "text_document_versions",
    schemaExport: "textDocumentVersions",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "Revision history of the person's Markdown documents. Authored content, deleted on request and exported in full."
  },
  {
    table: "nodetool_search_items",
    schemaExport: "searchItems",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: false,
    justification:
      "The library search index: one row per asset or document, copying its name, prompt, tags and other metadata. Deleted on request. Not exported, because it is derived from the asset and document rows the export already holds."
  },
  {
    table: "nodetool_search_chunks",
    schemaExport: "searchChunks",
    disposition: "delete",
    reach: { kind: "indirect", column: "item_id", parent: "nodetool_search_items" },
    exported: false,
    justification:
      "Passages of text from the person's assets and documents, kept for search. Deleted with the person's index items. Not exported, because the text is a copy of content the export already holds."
  },
  {
    table: "nodetool_search_leases",
    schemaExport: "searchLeases",
    disposition: "not-personal",
    reach: { kind: "none" },
    exported: false,
    justification:
      "Cross-process leases of the library indexers, such as the hosted embedding budget. Each row names a lease and the indexer process holding it, never an account."
  },
  {
    table: "image_documents",
    schemaExport: "imageDocuments",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification: "Sketch/image editor documents the person authored."
  },
  {
    table: "image_document_versions",
    schemaExport: "imageDocumentVersions",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "Revision history of those image documents. Deleted explicitly rather than through the declared cascade, which SQLite only enforces when `PRAGMA foreign_keys` is on for that connection."
  },
  {
    table: "timeline_sequences",
    schemaExport: "timelineSequences",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "Video timelines the person edited, including the full timeline document. Authored content."
  },
  {
    table: "timeline_sequence_versions",
    schemaExport: "timelineSequenceVersions",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "Revision history of those timelines. Deleted explicitly for the same reason as the other version tables: the cascade is not guaranteed on a SQLite connection."
  },

  {
    table:"app_instances",schemaExport:"appInstances",disposition:"delete",
    reach:{kind:"direct",column:"user_id"},exported:true,
    justification:"Owner working copies of mini apps with immutable execution snapshots and variable state. Erased with the account and exported to the owner."
  },
  // ── Published applications ─────────────────────────────────────────

  {
    table: "applications",
    schemaExport: "applications",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "Mini-apps the person built. Deleted last among the application tables, so a failure part-way leaves the app whole rather than half-erased — the ordering `Application.delete` already uses, because the child rows carry no owner of their own and a leftover child is readable by whoever next claims the id."
  },
  {
    table: "application_versions",
    schemaExport: "applicationVersions",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "Released versions, each holding the app document and its workflow graphs. Deleted explicitly rather than relying on the declared cascade: `PRAGMA foreign_keys` is per-connection and a connection opened without it silently keeps the children."
  },
  {
    table: "application_deployments",
    schemaExport: "applicationDeployments",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    withheldColumns: ["token"],
    exported: true,
    justification:
      "Deployment records for a published app. The `token` is a live bearer credential for invoking it, so it is withheld from the export and the row is deleted."
  },
  {
    table: "application_invocations",
    schemaExport: "applicationInvocations",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "Per-run spend telemetry for the person's own app: estimate, actual, status. Deleted with the app rather than retained, because the money side is already recorded in `nodetool_credit_ledger` and `nodetool_predictions`, which do survive — keeping a third copy would retain more than the accounting basis needs."
  },
  {
    table: "application_budgets",
    schemaExport: "applicationBudgets",
    disposition: "delete",
    reach: {
      kind: "indirect",
      column: "application_id",
      parent: "applications"
    },
    exported: true,
    justification:
      "The spend ceiling for one app. Keyed only by `application_id`, so a user_id sweep misses it and leaves an orphan budget row; erasure resolves it through the person's applications."
  },

  // ── Infrastructure: no personal data ───────────────────────────────

  {
    table: "worker_profiles",
    schemaExport: "workerProfiles",
    disposition: "not-personal",
    reach: { kind: "none" },
    exported: false,
    justification:
      "A reusable preset for provisioning a GPU worker: image, hardware spec, timeouts. Operator configuration shared by the whole install, with no column naming a person."
  },
  {
    table: "access_epochs",
    schemaExport: "accessEpochs",
    disposition: "not-personal",
    reach: { kind: "none" },
    exported: false,
    justification:
      "A counter per document and project that orders access changes against writes. It names a document or project id and a number, never a person."
  },
  {
    table: "cloud_transfers",
    schemaExport: "cloudTransfers",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: false,
    justification:
      "Which cloud project a person sent a transfer to, its state and its times. Operational state of the upload; the documents and files it carried are exported with their own tables. Deleted with the account."
  },
  {
    table: "cloud_transfer_attempts",
    schemaExport: "cloudTransferAttempts",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: false,
    justification:
      "The recorded result of each commit attempt of a transfer: a digest and the outcome with refusal codes and document ids. Operational state; deleted with the account."
  },
  {
    table: "transfer_placements",
    schemaExport: "transferPlacements",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: false,
    justification:
      "Files a committed transfer has yet to copy into its project's folder: a path and a hash. Short-lived operational state; the files are exported with the folder. Deleted with the account."
  },
  {
    table: "recovery_copies",
    schemaExport: "recoveryCopies",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: false,
    justification:
      "Which file a transfer replaced, with the hash of the replaced bytes, kept for 30 days. The bytes are in the blob store under that hash and go with the account's blob rows. Deleted with the account."
  },
  {
    table: "transferred_conversations",
    schemaExport: "transferredConversations",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: false,
    justification:
      "Which cloud conversation a transfer made from a conversation on the sending device: two thread ids. The conversation itself is exported with the threads. Deleted with the account."
  },
  {
    table: "document_activity",
    schemaExport: "documentActivity",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: false,
    justification:
      "The person's accepted renames and moves of documents, with the names and project ids before and after. The documents carry their current names. Deleted with the account."
  },
  {
    table: "revision_sets",
    schemaExport: "revisionSets",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: false,
    justification:
      "A download the person started from a cloud project: the project id and when it expires, seven days after it began. Short-lived operational state. Deleted with the account."
  },
  {
    table: "revision_set_entries",
    schemaExport: "revisionSetEntries",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: false,
    justification:
      "Which revision of each document a download fixed: a version id, a content hash and the document's name and settings, which the document itself holds. Short-lived operational state. Deleted with the account."
  },
  {
    table: "revision_set_files",
    schemaExport: "revisionSetFiles",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: false,
    justification:
      "Which file hashes a download needs, by asset id. The files are exported with the assets that name them. Short-lived operational state. Deleted with the account."
  },
  {
    table: "revision_set_workspace_files",
    schemaExport: "revisionSetWorkspaceFiles",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: false,
    justification:
      "Which workspace files of the owner's cloud folder a download needs, by path and hash. The files are in the exported folder. Short-lived operational state. Deleted with the account."
  },
  {
    table: "project_workspace_hashes",
    schemaExport: "projectWorkspaceHashes",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: false,
    justification:
      "The hash, size and modification time the server read from each workspace file of a cloud project's folder, so a later download does not read it again. The files are in the exported folder. Deleted with the account."
  },
  {
    table: "project_blobs",
    schemaExport: "projectBlobs",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: false,
    justification:
      "Which file hashes and sizes each cloud project holds. The files themselves are exported with the assets that name them, so these rows add nothing to an export. Deleted with the account; the blob cleanup then deletes the objects no row names."
  },
  {
    table: "project_erased_files",
    schemaExport: "projectErasedFiles",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: false,
    justification:
      "The files an owner erased from a cloud project: a hash, a size, asset ids and when. Operational state of the project's storage; the documents that refer to the files are exported with their own tables. Deleted with the account."
  },
  {
    table: "project_missing_files",
    schemaExport: "projectMissingFiles",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: false,
    justification:
      "The files a committed transfer confirmed missing from a cloud project: an asset id, the hash and size the sender knew, and the reason. Operational state of the project's Incomplete mark. Deleted with the account."
  },
  {
    table: "nodetool_deleted_documents",
    schemaExport: "deletedDocuments",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "Documents this person deleted, kept with their versions and sharing rows until the restore period ends. The content is the person's own work. Deleted with the account; exported because it is the only copy until the purge."
  },
  {
    table: "cloud_drafts",
    schemaExport: "cloudDrafts",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "Edits of a cloud document that the native app has not yet sent to the cloud server. The content is the person's own work. Deleted with the account; exported because it may be the only copy of those edits."
  },
  {
    table: "cloud_open_state",
    schemaExport: "cloudOpenState",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: true,
    justification:
      "The role, options and last contact the native app recorded for each cloud document the person opened. Deleted with the account; exported because it lists which documents the person worked on."
  },
  {
    table: "cloud_links",
    schemaExport: "cloudLinks",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: false,
    justification:
      "Which local project the native app linked to which cloud project, on which server and account. Bookkeeping the app needs to synchronize, and the cloud project lists the same link from its side. Deleted with the account."
  },
  {
    table: "cloud_link_documents",
    schemaExport: "cloudLinkDocuments",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: false,
    justification:
      "The pair of local and cloud ids of each linked document and the content hash and revision of its last exchange. The documents themselves are exported. Deleted with the account."
  },
  {
    table: "cloud_link_files",
    schemaExport: "cloudLinkFiles",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: false,
    justification:
      "The hash of the bytes the last exchange gave each asset of a linked project. The files are exported with their assets. Deleted with the account."
  },
  {
    table: "cloud_link_workspace_files",
    schemaExport: "cloudLinkWorkspaceFiles",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: false,
    justification:
      "The hash, size and modification time of the bytes the last exchange gave each workspace file of a linked project. The files are in the exported folder. Deleted with the account."
  },
  {
    table: "cloud_receives",
    schemaExport: "cloudReceives",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: false,
    justification:
      "A download from a cloud project that has not finished: the captured document list and the person's choices on the review sheet. Short-lived operational state that ends with the download. Deleted with the account."
  },
  {
    table: "cloud_sends",
    schemaExport: "cloudSends",
    disposition: "delete",
    reach: { kind: "direct", column: "user_id" },
    exported: false,
    justification:
      "An upload to a cloud project that has not finished: the captured documents and file list, which the local project still holds. Short-lived operational state that ends with the upload. Deleted with the account."
  },
  {
    table: "worker_instances",
    schemaExport: "workerInstances",
    disposition: "not-personal",
    reach: { kind: "none" },
    exported: false,
    justification:
      "A live handle to a provisioned pod: provider reference, websocket URL, encrypted pod token, status. `attached_to` names the device a pod is bound to, not an account. Instances are ephemeral and torn down by the compute reaper; erasing one on a person's request would kill a running pod that may not be theirs."
  },
  {
    table: "nodetool_analytics_events",
    schemaExport: "analyticsEvents",
    disposition: "not-personal",
    reach: { kind: "none" },
    exported: false,
    justification:
      "Anonymous product-analytics events. Columns are allowlisted enums plus a random installation ID that rotates every 30 days and is generated on the device, never from an account. No column can hold a user, account, IP address or user agent, so there is no person to reach. Rows are pruned after 30 days."
  },
  {
    table: "nodetool_analytics_daily",
    schemaExport: "analyticsDaily",
    disposition: "not-personal",
    reach: { kind: "none" },
    exported: false,
    justification:
      "Daily counts of anonymous analytics events by event, client type, platform, version and enum properties. Aggregates with no installation, session or account identifier."
  },
  {
    table: "nodetool_team_tasks",
    schemaExport: "teamTasks",
    disposition: "not-personal",
    reach: { kind: "none" },
    exported: false,
    justification:
      "The agent team task board. `created_by` and `claimed_by` name an agent within a team, not an authenticated account, and there is no user_id or team-to-user mapping to reach a person by. No code in this repo writes the table today — the only references are the schema, the migration and the DDL. Revisit the classification in the same change that adds a writer: if tasks become user-attributable, this becomes a `delete` entry."
  }
];

/** Dispositions that require erasure to do something to the table. */
const ACTIONABLE: readonly PersonalDataDisposition[] = [
  "delete",
  "redact",
  "retain",
  "anonymize"
];

/** True when erasure must handle this table rather than skip it. */
export function isActionable(entry: PersonalDataEntry): boolean {
  return ACTIONABLE.includes(entry.disposition);
}
