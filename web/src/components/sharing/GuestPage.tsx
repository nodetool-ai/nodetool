/**
 * Landing page of a guest link (`/guest/:link`): a person without an account
 * joins a shared document with a name and works on it here.
 *
 * The page draws one document and no workspace around it, because everything
 * else in the workspace belongs to an account. A guest who comes back in the
 * same browser goes straight to the document.
 */
import React, { memo, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import { GUEST_NAME_MAX_LENGTH } from "@nodetool-ai/protocol/api-schemas/document-sharing.js";
import {
  AlertBanner,
  Caption,
  Card,
  Chip,
  EditorButton,
  EmptyState,
  FlexColumn,
  FlexRow,
  LoadingSpinner,
  SPACING,
  Text,
  TextInput,
  TruncatedText
} from "../ui_primitives";
import { tabId, type WorkspaceTab } from "../../stores/WorkspaceTabsStore";
import useAuth from "../../stores/useAuth";
import { hasUnsavedDocumentDrafts } from "../../stores/documentSync";
import { useNotificationStore } from "../../stores/NotificationStore";
import { trpc } from "../../trpc/client";
import { globalWebSocketManager } from "../../lib/websocket/GlobalWebSocketManager";
import {
  GuestAccessError,
  fetchGuestLink,
  forgetGuestSession,
  getGuestSession,
  joinAsGuest,
  leaveAsGuest,
  type GuestLinkDocument
} from "../../lib/guestSession";
import "./GuestPage.css";

const TimelineSurface = React.lazy(
  () => import("../workspace/TimelineSurface")
);
const StoryboardSurface = React.lazy(
  () => import("../workspace/StoryboardSurface")
);
const ScriptSurface = React.lazy(() => import("../workspace/ScriptSurface"));
const SketchSurface = React.lazy(() => import("../workspace/SketchSurface"));

const JOIN_CARD_WIDTH = 400;

/** How often an open document asks for the role the owner set. */
const ROLE_REFRESH_MS = 30_000;

/** How long Leave waits for the autosave of the last changes. */
const LAST_SAVE_TIMEOUT_MS = 10_000;
const LAST_SAVE_POLL_MS = 100;

/** Wait for the open editor's autosave. False when it did not finish. */
const lastChangesSaved = async (): Promise<boolean> => {
  const deadline = Date.now() + LAST_SAVE_TIMEOUT_MS;
  while (hasUnsavedDocumentDrafts()) {
    if (Date.now() >= deadline) {
      return false;
    }
    await new Promise((resolve) => setTimeout(resolve, LAST_SAVE_POLL_MS));
  }
  return true;
};

const codeOf = (error: Error | null): GuestAccessError["code"] | null =>
  error instanceof GuestAccessError ? error.code : error && "request_failed";

/** The message for a refused request, as an i18n key. */
const messageKey = (code: GuestAccessError["code"]) => {
  switch (code) {
    case "guest_link_unavailable":
      return "shareDocument.guest.unavailable";
    case "guest_access_removed":
      return "shareDocument.guest.removed";
    case "guest_limit_reached":
      return "shareDocument.guest.full";
    default:
      return "shareDocument.guest.failed";
  }
};

const GuestSurface = ({ document }: { document: GuestLinkDocument }) => {
  const { type, id, name, role } = document;
  const mode = role === "editor" ? "edit" : "view";
  const [tab] = useState<WorkspaceTab>(() => ({
    id: tabId(type, id),
    type,
    ref: id,
    mode,
    title: name
  }));
  const surface = { refId: id, mode, active: true, tab } as const;
  switch (type) {
    case "timeline":
      return <TimelineSurface {...surface} hideAssistant />;
    case "storyboard":
      return <StoryboardSurface {...surface} hideAssistant />;
    case "script":
      return <ScriptSurface {...surface} hideAssistant />;
    case "sketch":
      return <SketchSurface {...surface} readOnly={role !== "editor"} />;
  }
};

const LeaveButton = ({ canEdit }: { canEdit: boolean }) => {
  const { t } = useTranslation();
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );
  const [warned, setWarned] = useState(false);
  const { mutate: leave, isPending } = useMutation({
    mutationFn: async () => {
      // A guest who was told about unsaved changes can still leave.
      if (!canEdit || warned || (await lastChangesSaved())) {
        await leaveAsGuest();
        return;
      }
      setWarned(true);
      addNotification({
        type: "error",
        content: t("screens4_20.storyboardBoard.latestChangesNotSaved"),
        alert: true
      });
    }
  });
  return (
    <EditorButton
      density="compact"
      loading={isPending}
      disabled={isPending}
      onClick={() => leave()}
    >
      {t("shareDocument.guest.leave")}
    </EditorButton>
  );
};

const GuestDocument = ({ document: joined }: { document: GuestLinkDocument }) => {
  const { t } = useTranslation();
  const guestName = getGuestSession()?.user.name ?? "";
  // The owner can change the role, or remove the guest, at any time.
  const { data } = trpc.documentSharing.access.useQuery(
    { type: joined.type, id: joined.id },
    { refetchInterval: ROLE_REFRESH_MS, refetchOnWindowFocus: true }
  );
  const role = data?.access
    ? data.access.role === "editor"
      ? "editor"
      : "viewer"
    : joined.role;
  const document: GuestLinkDocument = { ...joined, role };
  // Changes by other people arrive on the shared socket. In the workspace
  // other views open it. Here the document is alone on the page.
  useEffect(() => {
    globalWebSocketManager.ensureConnection().catch((error: unknown) => {
      // The manager keeps retrying.
      console.debug("GuestPage: connection failed", error);
    });
  }, []);
  if (data?.access === null) {
    return (
      <EmptyState variant="error" title={t("shareDocument.guest.removed")} />
    );
  }
  return (
    <FlexColumn gap={0} fullHeight fullWidth className="nt-web-guest-page-948785-sx-1">
      <FlexRow
        component="header"
        align="center"
        justify="space-between"
        gap={SPACING.md}
        className="nt-web-guest-page-948785-sx-2"
      >
        <FlexRow align="center" gap={SPACING.sm} className="nt-web-guest-page-948785-sx-3">
          <TruncatedText>{document.name}</TruncatedText>
          <Chip
            size="small"
            label={
              document.role === "editor"
                ? t("pass3_37.shareWorkflow.roleEditor")
                : t("pass3_37.shareWorkflow.roleViewer")
            }
          />
        </FlexRow>
        <FlexRow align="center" gap={SPACING.sm} className="nt-web-guest-page-948785-sx-3">
          <TruncatedText>
            {t("shareDocument.guest.signedInAs", { name: guestName })}
          </TruncatedText>
          <LeaveButton canEdit={role === "editor"} />
        </FlexRow>
      </FlexRow>
      {/* The image editor has no read-only mode. */}
      {document.type === "sketch" && document.role === "viewer" && (
        <AlertBanner severity="info" compact>
          {t("shareDocument.guest.viewOnlyImage")}
        </AlertBanner>
      )}
      <FlexColumn gap={0} className="nt-web-guest-page-948785-sx-4">
        <React.Suspense fallback={<LoadingSpinner />}>
          {/* The editors read the mode once, when they open. */}
          <GuestSurface key={role} document={document} />
        </React.Suspense>
      </FlexColumn>
    </FlexColumn>
  );
};

interface JoinFormProps {
  documentName: string;
  joining: boolean;
  error: GuestAccessError["code"] | null;
  onJoin: (name: string) => void;
}

const JoinForm = ({ documentName, joining, error, onJoin }: JoinFormProps) => {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const trimmed = name.trim();
  return (
    <Card
      variant="outlined"
      padding="spacious"
      sx={{ maxWidth: JOIN_CARD_WIDTH }} className="nt-web-guest-page-948785-sx-5"
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (trimmed && !joining) {
            onJoin(trimmed);
          }
        }}
      >
        <FlexColumn gap={SPACING.lg}>
          <FlexColumn gap={SPACING.xs}>
            <Text component="h1" size="big">
              {t("shareDocument.guest.joinTitle", { name: documentName })}
            </Text>
            <Caption>{t("shareDocument.guest.joinDescription")}</Caption>
          </FlexColumn>
          {error && (
            <AlertBanner severity="error" compact>
              {t(messageKey(error))}
            </AlertBanner>
          )}
          <TextInput
            label={t("shareDocument.guest.nameLabel")}
            value={name}
            onChange={(event) => setName(event.target.value)}
            autoFocus
            autoComplete="name"
            slotProps={{ htmlInput: { maxLength: GUEST_NAME_MAX_LENGTH } }}
          />
          <EditorButton
            type="submit"
            variant="contained"
            fullWidth
            loading={joining}
            disabled={!trimmed || joining}
          >
            {t("shareDocument.guest.join")}
          </EditorButton>
        </FlexColumn>
      </form>
    </Card>
  );
};

const GuestPage = () => {
  const { t } = useTranslation();
  const { link = "" } = useParams<{ link: string }>();
  const initializeAuth = useAuth((state) => state.initialize);
  const [returning, setReturning] = useState(() => getGuestSession() !== null);
  const rejoinedLink = useRef<string | null>(null);

  const { mutate: join, ...joining } = useMutation({
    mutationFn: (name?: string) => joinAsGuest(link, name),
    // The stores and transports read the new session from here on.
    onSuccess: () => initializeAuth(),
    onError: (error) => {
      // The server no longer knows the stored guest, so ask for a name again.
      if (codeOf(error) === "guest_name_required") {
        forgetGuestSession();
        void initializeAuth();
        setReturning(false);
      }
    }
  });
  const preview = useQuery({
    queryKey: ["guest-link", link],
    queryFn: () => fetchGuestLink(link),
    enabled: !returning,
    retry: false,
    staleTime: Infinity
  });

  useEffect(() => {
    if (!returning || rejoinedLink.current === link) return;
    rejoinedLink.current = link;
    join(undefined);
  }, [returning, link, join]);

  const handleJoin = useCallback((name: string) => join(name), [join]);

  if (joining.data) {
    return <GuestDocument document={joining.data} />;
  }

  const joinError = codeOf(joining.error);
  const fatal = returning ? joinError : codeOf(preview.error);
  return (
    <FlexColumn
      align="center"
      justify="center"
      fullHeight
      fullWidth
      padding={SPACING.xl}
    >
      {fatal ? (
        <EmptyState variant="error" title={t(messageKey(fatal))} />
      ) : preview.data ? (
        <JoinForm
          documentName={preview.data.name}
          joining={joining.isPending}
          error={joinError === "guest_name_required" ? null : joinError}
          onJoin={handleJoin}
        />
      ) : (
        <LoadingSpinner text={t("shareDocument.accept.opening")} />
      )}
    </FlexColumn>
  );
};

export default memo(GuestPage);
