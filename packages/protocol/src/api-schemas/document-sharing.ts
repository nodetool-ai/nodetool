/**
 * Document sharing — the `documentSharing.*` tRPC procedures.
 *
 * Private sharing for project documents other than workflows, which keep
 * `workflows.sharing.*`. The owner mints role-scoped links; any signed-in
 * user who redeems one becomes a collaborator. A "viewer" opens the document,
 * an "editor" also saves changes. Only the owner manages links and grants and
 * deletes the document. See packages/models document-sharing.
 */

import { z } from "zod";

import {
  collaboratorRoleSchema,
  shareRoleSchema,
  shareOptionsPatch,
  shareOptionsSchema,
  sharingPersonItem,
  effectiveAccessItem
} from "./workflows.js";

export const sharedDocumentTypeSchema = z.enum([
  "storyboard",
  "script",
  "timeline",
  "sketch",
  "application",
  "jsscript"
]);
export type SharedDocumentTypeValue = z.infer<typeof sharedDocumentTypeSchema>;

/** A document named by kind and id. */
export const documentRefInput = z.object({
  type: sharedDocumentTypeSchema,
  id: z.string().min(1)
});
export type DocumentRefInput = z.infer<typeof documentRefInput>;

export const documentCollaboratorItem = z.object({
  user_id: z.string(),
  role: collaboratorRoleSchema,
  invited_by: z.string(),
  created_at: z.string().nullable().optional(),
  /** From the user directory, when the collaborator has signed in through SSO. */
  display_name: z.string().nullable().optional(),
  email: z.string().nullable().optional(),
  /** The link this grant came from, null for an invitation. */
  share_id: z.string().nullable().optional(),
  /** True for a guest, whose name is self-chosen and proves nothing. */
  is_guest: z.boolean().optional(),
  /** An invitation's own options. A link grant reads its link's. */
  options: shareOptionsSchema.optional()
});
export type DocumentCollaboratorItem = z.infer<
  typeof documentCollaboratorItem
>;

export const documentShareItem = z.object({
  id: z.string(),
  token: z.string(),
  /** "public" is a review link: read-only, no account, never a grant. */
  role: shareRoleSchema,
  created_at: z.string().nullable().optional(),
  /** Same as `disabled_at`. Kept for older clients. */
  revoked_at: z.string().nullable().optional(),
  disabled_at: z.string().nullable().optional(),
  options: shareOptionsSchema.optional(),
  /** A notice for the owner, such as `history_off`, until dismissed. */
  owner_notice: z.string().nullable().optional()
});
export type DocumentShareItem = z.infer<typeof documentShareItem>;

export const documentSharingGetOutput = z.object({
  collaborators: z.array(documentCollaboratorItem),
  shares: z.array(documentShareItem),
  /** Each person once, with their effective role and options (P6). */
  people: z.array(sharingPersonItem).optional()
});
export type DocumentSharingGetOutput = z.infer<
  typeof documentSharingGetOutput
>;

/** Document kinds a "public" review link can be minted for. */
export const REVIEW_LINK_DOCUMENT_TYPES = ["storyboard"] as const;

export const documentSharingCreateLinkInput = documentRefInput.extend({
  role: shareRoleSchema
});

/**
 * Document kinds a guest link can be made for. An app or a JS script runs
 * code on the owner's account, so those two need a signed-in collaborator.
 */
export const GUEST_LINK_DOCUMENT_TYPES = [
  "storyboard",
  "script",
  "timeline",
  "sketch"
] as const;
export const guestLinkDocumentTypeSchema = z.enum(GUEST_LINK_DOCUMENT_TYPES);
export type GuestLinkDocumentType = z.infer<typeof guestLinkDocumentTypeSchema>;

export const documentSharingCreateGuestLinkInput = z.object({
  type: guestLinkDocumentTypeSchema,
  id: z.string().min(1),
  role: collaboratorRoleSchema
});

export const documentSharingCreateGuestLinkOutput = z.object({
  /** The link that carries the role and the options. Revoking it ends both. */
  share: documentShareItem,
  /** The token of the `/guest/<token>` URL. */
  guest_token: z.string(),
  /**
   * The origin other people reach this server at (`NODETOOL_PUBLIC_URL`), or
   * null when it is not set and the owner's own address is the best guess.
   */
  public_origin: z.string().nullable()
});

export const documentSharingRevokeLinkInput = documentRefInput.extend({
  share_id: z.string().min(1)
});

export const documentSharingSetRoleInput = documentRefInput.extend({
  user_id: z.string().min(1),
  role: collaboratorRoleSchema
});

/**
 * Give a person from the user directory access by name, without a link.
 * The options are the invitation's own.
 */
export const documentSharingInviteInput = documentSharingSetRoleInput.extend({
  options: shareOptionsPatch.optional()
});

/** Change a link's options. They apply to everyone who joined through it. */
export const documentSharingSetLinkOptionsInput = documentRefInput.extend({
  share_id: z.string().min(1),
  options: shareOptionsPatch
});

/** Change the options of a person's invitation. */
export const documentSharingSetInvitationOptionsInput = documentRefInput.extend(
  {
    user_id: z.string().min(1),
    options: shareOptionsPatch
  }
);

/** Dismiss the owner notice on a link. */
export const documentSharingDismissNoticeInput = documentSharingRevokeLinkInput;

export const documentSharingRemoveCollaboratorInput = documentRefInput.extend({
  user_id: z.string().min(1)
});

export const documentSharingOkOutput = z.object({ ok: z.literal(true) });

export const documentSharingAcceptInput = z.object({
  token: z.string().min(1)
});

/** A document the caller can open, with their role on it. */
export const sharedDocumentItem = z.object({
  type: sharedDocumentTypeSchema,
  id: z.string(),
  name: z.string(),
  owner_id: z.string(),
  role: collaboratorRoleSchema,
  updated_at: z.string().nullable().optional()
});
export type SharedDocumentItem = z.infer<typeof sharedDocumentItem>;

export const documentSharingAcceptOutput = sharedDocumentItem;

export const documentSharedWithMeOutput = z.object({
  documents: z.array(sharedDocumentItem)
});
export type DocumentSharedWithMeOutput = z.infer<
  typeof documentSharedWithMeOutput
>;

/** The caller's role and options on a document, null without access. */
export const documentSharingAccessOutput = z.object({
  access: effectiveAccessItem.nullable()
});
export type DocumentSharingAccessOutput = z.infer<
  typeof documentSharingAccessOutput
>;

/** One shot of a storyboard behind a review link. */
export const publicSharedStoryboardShot = z.object({
  id: z.string(),
  /** 1-based scene and shot numbers, as the board's cards show them. */
  scene: z.number().int(),
  shot: z.number().int(),
  action: z.string(),
  duration_seconds: z.number().nullable(),
  /** Whether `/shots/:id/still` and `/shots/:id/clip` answer for this shot. */
  has_still: z.boolean(),
  has_clip: z.boolean()
});
export type PublicSharedStoryboardShot = z.infer<
  typeof publicSharedStoryboardShot
>;

/**
 * A storyboard as its review link shows it: the name, the frame shape and the
 * shots in board order. No owner, prompts, models, notes or asset ids.
 */
export const publicSharedStoryboard = z.object({
  name: z.string(),
  aspect_ratio: z.string(),
  shots: z.array(publicSharedStoryboardShot)
});
export type PublicSharedStoryboard = z.infer<typeof publicSharedStoryboard>;

// ── Guest sign-in (`/api/guest/*`, no account) ────────────────────────────

/** The longest name a guest can give. */
export const GUEST_NAME_MAX_LENGTH = 60;

/** The document a guest link opens, shown before the guest gives a name. */
export const guestLinkDocument = z.object({
  type: guestLinkDocumentTypeSchema,
  id: z.string(),
  name: z.string(),
  role: collaboratorRoleSchema
});
export type GuestLinkDocument = z.infer<typeof guestLinkDocument>;

export const guestLinkOutput = z.object({ document: guestLinkDocument });
export type GuestLinkOutput = z.infer<typeof guestLinkOutput>;

/**
 * Join through a guest link. `name` is required for a new guest and ignored
 * for one who sends their guest session token along.
 */
export const guestSessionInput = z.object({
  link: z.string().min(1).max(256),
  name: z.string().max(400).optional()
});
export type GuestSessionInput = z.infer<typeof guestSessionInput>;

export const guestSessionOutput = z.object({
  token: z.string(),
  expires_at: z.string(),
  user: z.object({ id: z.string(), name: z.string() }),
  document: guestLinkDocument
});
export type GuestSessionOutput = z.infer<typeof guestSessionOutput>;

/** Why a guest request was refused, in the `error` field. */
export const guestErrorCode = z.enum([
  "guest_link_unavailable",
  "guest_name_required",
  "guest_access_removed",
  "guest_limit_reached",
  "invalid_request"
]);
export type GuestErrorCode = z.infer<typeof guestErrorCode>;
