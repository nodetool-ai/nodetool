/**
 * Server state for sharing project documents other than workflows:
 * storyboards, scripts, timelines, sketches, apps and JS scripts.
 *
 * Same model as workflow sharing (`useWorkflowSharing`): the owner mints
 * role-scoped links, and anyone signed in who redeems one becomes a
 * collaborator. A storyboard also has a review link (role `public`): anyone
 * plays the board read-only through it, without an account. A guest link gives
 * the role of a view or edit link to people who join with a name and have no
 * account. Backed by the
 * `documentSharing.*` tRPC procedures, and by the unauthenticated
 * `GET /api/shared-storyboards/:token` for the review read.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { documentSharing } from "@nodetool-ai/protocol/api-schemas";
import { GUEST_LINK_DOCUMENT_TYPES } from "@nodetool-ai/protocol/api-schemas/document-sharing.js";
import { trpcClient } from "../trpc/client";
import type {
  CollaboratorRole,
  ShareOptionsPatch,
  ShareRole
} from "./useWorkflowSharing";
import { noteShareLinkCreated } from "../lib/analytics";
import { shareLinkOrigin } from "../lib/cloud/cloudWindow";
import { BASE_URL } from "../stores/BASE_URL";
import {
  asResolvedMediaUrl,
  type ResolvedMediaUrl
} from "../utils/resolveMediaUri";

export type PublicSharedStoryboard = documentSharing.PublicSharedStoryboard;
export type PublicSharedStoryboardShot =
  documentSharing.PublicSharedStoryboardShot;

export type SharedDocumentType = documentSharing.SharedDocumentTypeValue;

export const SHARED_DOCUMENT_TYPES: readonly SharedDocumentType[] = [
  "storyboard",
  "script",
  "timeline",
  "sketch",
  "application",
  "jsscript"
];

export const isSharedDocumentType = (
  value: string
): value is SharedDocumentType =>
  (SHARED_DOCUMENT_TYPES as readonly string[]).includes(value);

export interface SharedDocumentTarget {
  type: SharedDocumentType;
  id: string;
}

export const documentSharingQueryKey = (target: SharedDocumentTarget) =>
  ["documents", target.type, target.id, "sharing"] as const;

export const documentsSharedWithMeQueryKey = [
  "documents",
  "shared-with-me"
] as const;

/** Document kinds that have a review link. */
export const hasReviewLink = (type: string): boolean => type === "storyboard";

/** Document kinds that people without an account can join. */
export const hasGuestLink = (
  type: string
): type is documentSharing.GuestLinkDocumentType =>
  (GUEST_LINK_DOCUMENT_TYPES as readonly string[]).includes(type);

/** The URL of a guest link, at the address other people reach the server at. */
export const guestLinkUrl = ({
  guest_token,
  public_origin
}: {
  guest_token: string;
  public_origin: string | null;
}): string => `${public_origin ?? shareLinkOrigin()}/guest/${guest_token}`;

const LOOPBACK_HOST = /^(localhost|.*\.localhost|127(\.\d+){3}|\[::1\])$/;

/** Whether a link reaches its server from the owner's own computer only. */
export const isLoopbackUrl = (url: string): boolean =>
  LOOPBACK_HOST.test(new URL(url).hostname);

/**
 * The URL a document share link opens: a review link goes to the read-only
 * play-through, any other role to the page that redeems it into a grant.
 */
export const documentShareUrlForToken = (
  token: string,
  role: ShareRole = "viewer"
): string =>
  role === "public"
    ? `${shareLinkOrigin()}/review/${token}`
    : `${shareLinkOrigin()}/share/document/${token}`;

export const publicSharedStoryboardQueryKey = (token: string) =>
  ["storyboards", "review-link", token] as const;

/**
 * A storyboard behind a review link. Plain `fetch` rather than tRPC: the page
 * opens without an account, and only this REST route is exempt from auth.
 */
export const fetchPublicSharedStoryboard = async (
  token: string
): Promise<PublicSharedStoryboard> => {
  const response = await fetch(
    `${BASE_URL}/api/shared-storyboards/${encodeURIComponent(token)}`
  );
  if (!response.ok) {
    throw new Error("This storyboard is not available");
  }
  return (await response.json()) as PublicSharedStoryboard;
};

export const usePublicSharedStoryboard = (token: string | undefined) =>
  useQuery({
    queryKey: publicSharedStoryboardQueryKey(token ?? ""),
    queryFn: () => fetchPublicSharedStoryboard(token as string),
    enabled: !!token,
    staleTime: 30 * 1000,
    retry: false
  });

/**
 * The still or clip of one shot behind a review link. The server resolves the
 * shot's stored picture itself, so this URL is already renderable.
 */
export const publicShotMediaUrl = (
  token: string,
  shotId: string,
  slot: "still" | "clip"
): ResolvedMediaUrl | "" =>
  asResolvedMediaUrl(
    `${BASE_URL}/api/shared-storyboards/${encodeURIComponent(
      token
    )}/shots/${encodeURIComponent(shotId)}/${slot}`
  ) ?? "";

/** Collaborators and links, for the owner's share dialog. */
export const useDocumentSharing = (
  target: SharedDocumentTarget | null
) => {
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: target
      ? documentSharingQueryKey(target)
      : ["documents", "none", "sharing"],
    queryFn: () =>
      trpcClient.documentSharing.get.query(target as SharedDocumentTarget),
    enabled: target !== null,
    staleTime: 10 * 1000
  });

  const invalidate = () => {
    if (target) {
      queryClient.invalidateQueries({
        queryKey: documentSharingQueryKey(target)
      });
    }
  };

  const ref = () => target as SharedDocumentTarget;

  const createLink = useMutation({
    mutationFn: (role: ShareRole) =>
      trpcClient.documentSharing.createLink.mutate({ ...ref(), role }),
    onSuccess: (_link, role) => {
      noteShareLinkCreated(ref().type, role);
      invalidate();
    }
  });

  const createGuestLink = useMutation({
    mutationFn: (opts: {
      type: documentSharing.GuestLinkDocumentType;
      role: CollaboratorRole;
    }) =>
      trpcClient.documentSharing.createGuestLink.mutate({
        type: opts.type,
        id: ref().id,
        role: opts.role
      }),
    onSuccess: (_link, { type, role }) => {
      noteShareLinkCreated(type, role);
      invalidate();
    }
  });

  const revokeLink = useMutation({
    mutationFn: (shareId: string) =>
      trpcClient.documentSharing.revokeLink.mutate({
        ...ref(),
        share_id: shareId
      }),
    onSuccess: invalidate
  });

  const setRole = useMutation({
    mutationFn: (opts: { userId: string; role: CollaboratorRole }) =>
      trpcClient.documentSharing.setRole.mutate({
        ...ref(),
        user_id: opts.userId,
        role: opts.role
      }),
    onSuccess: invalidate
  });

  const removeCollaborator = useMutation({
    mutationFn: (userId: string) =>
      trpcClient.documentSharing.removeCollaborator.mutate({
        ...ref(),
        user_id: userId
      }),
    onSuccess: invalidate
  });

  const invite = useMutation({
    mutationFn: (opts: { userId: string; role: CollaboratorRole }) =>
      trpcClient.documentSharing.invite.mutate({
        ...ref(),
        user_id: opts.userId,
        role: opts.role
      }),
    onSuccess: invalidate
  });

  const setLinkOptions = useMutation({
    mutationFn: (opts: { shareId: string; options: ShareOptionsPatch }) =>
      trpcClient.documentSharing.setLinkOptions.mutate({
        ...ref(),
        share_id: opts.shareId,
        options: opts.options
      }),
    onSuccess: invalidate
  });

  const setInvitationOptions = useMutation({
    mutationFn: (opts: { userId: string; options: ShareOptionsPatch }) =>
      trpcClient.documentSharing.setInvitationOptions.mutate({
        ...ref(),
        user_id: opts.userId,
        options: opts.options
      }),
    onSuccess: invalidate
  });

  const dismissNotice = useMutation({
    mutationFn: (shareId: string) =>
      trpcClient.documentSharing.dismissNotice.mutate({
        ...ref(),
        share_id: shareId
      }),
    onSuccess: invalidate
  });

  return {
    query,
    createLink,
    createGuestLink,
    revokeLink,
    setRole,
    removeCollaborator,
    invite,
    setLinkOptions,
    setInvitationOptions,
    dismissNotice
  };
};

/** Redeem a document share token; resolves to the document and the role. */
export const useAcceptDocumentShare = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (token: string) =>
      trpcClient.documentSharing.accept.mutate({ token }),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: documentsSharedWithMeQueryKey
      });
    }
  });
};

/** Documents shared with the current user, with their role on each. */
export const useDocumentsSharedWithMe = () =>
  useQuery({
    queryKey: documentsSharedWithMeQueryKey,
    queryFn: () => trpcClient.documentSharing.sharedWithMe.query(),
    staleTime: 30 * 1000
  });
