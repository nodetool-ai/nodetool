/** @jsxImportSource @emotion/react */
import React, { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import AppInstanceManager from "./AppInstanceManager";
import AppRunHistory from "./AppRunHistory";
import type { ServerAppInstance } from "./runtime/appInstanceApi";
import { Render, type Data } from "@puckeditor/core";
import "../../styles/vendor/puck.css";

import type { JsScriptDocument } from "@nodetool-ai/protocol/api-schemas/js-scripts.js";
import type { runJsScript } from "../../editor_host/jsScript/runJsScript";
import {
  chatAppLayout,
  type ApplicationDocument
} from "@nodetool-ai/app-runtime";

import { Workflow } from "../../stores/ApiTypes";
import ReportBugButton from "../support/ReportBugButton";
import { AskRunAgentButton } from "../runs/AskRunAgentButton";
import { useAppOperationRun } from "../../hooks/useAppOperationRun";
import { useRunInspection } from "../../hooks/useRunInspection";
import { useRun } from "../../serverState/useRuns";
import { getAppSessionToken } from "../../lib/appSession";
import { useAppRuntime } from "./runtime/useAppRuntime";
import {
  AppRuntimeContext,
  useAppRuntimeContext,
  useRuntimeSelector
} from "./runtime/AppRuntimeContext";
import { useAppConfig } from "./puck/config";
import ChatAppView from "./chat/ChatAppView";
import AppRestartButton from "./AppRestartButton";
import {
  AlertBanner,
  Box,
  CloseButton,
  SPACING,
  LoadingSpinner,
  EditorButton,
  FlexColumn,
  FlexRow,
  Caption,
  Popover,
  Z_INDEX
} from "../ui_primitives";

const RuntimeRender = React.memo(Render);

interface AppRuntimeViewProps {
  workflow: Workflow;
  data: Data;
  /**
   * The app document, when the workflow carries one. Supplies the operation's
   * input mappings, declared variables, and resource bindings; without it the
   * runtime synthesizes a single-operation document from the graph.
   */
  document?: ApplicationDocument;
  /** The application record this app belongs to (budget + release metering). */
  application?: { id: string; version?: number };
  instanceId?: string;
  previewDraft?: boolean;
  selectedRunId?: string | null;
  onSelectRun?: (id: string | null) => void;
  onInstanceReady?: (instance: ServerAppInstance) => void;
  onAdvanced?: () => void;
  /**
   * Workflow graphs the caller already has, by id — the graphs a release
   * pinned. An operation whose workflow is here runs that exact graph.
   */
  workflowOverrides?: Record<string, Workflow>;
  scriptOverrides?: Record<string, JsScriptDocument>;
  scriptRunner?: typeof runJsScript;
  /** Where the surface wants the Inspect run button. */
  runActionsHost?: HTMLElement | null;
}

interface RuntimeErrorActionsProps {
  operationId: string;
  invocationId: string;
  name: string;
  error: string;
}

function RuntimeErrorActions({
  operationId,
  invocationId,
  name,
  error
}: RuntimeErrorActionsProps): React.ReactElement {
  const { t } = useTranslation();
  const { store } = useAppRuntimeContext();
  const { runId } = useAppOperationRun(operationId);
  const summary = useRun(runId);
  const spanId = summary.data?.summary.first_failed_span_id ?? undefined;
  const { openRunInspection } = useRunInspection();
  return (
    <FlexRow gap={SPACING.xs}>
      {runId ? (
        <EditorButton onClick={() => openRunInspection({ runId, spanId })}>
          {t("i18n-next8.appBuilder.runtime.viewTrace")}
        </EditorButton>
      ) : null}
      {runId ? <AskRunAgentButton runId={runId} spanId={spanId} /> : null}
      <ReportBugButton
        label={t("i18n-next8.appBuilder.runtime.reportFailure")}
        context={{
          source: "operation-failure",
          summary: t("i18n-next8.appBuilder.runtime.operationFailed", { operation: name || operationId }),
          errorText: error
        }}
      />
      <CloseButton
        onClick={() =>
          store
            .getState()
            .dispatchEvent({ type: "invocationError", invocationId, error: "" })
        }
      />
    </FlexRow>
  );
}

/**
 * One quiet entry point for run inspection. Actions per operation would sit
 * above the app's own title and read as part of the app.
 */
function RuntimeRunLinks({
  host
}: {
  /** A surface's document bar slot. Without one, the button sits above the app. */
  host?: HTMLElement | null;
}): React.ReactElement | null {
  const { t } = useTranslation();
  const { operations } = useAppRuntimeContext();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [withRuns, setWithRuns] = useState<ReadonlySet<string>>(new Set());
  const reportRun = useCallback((operationId: string, hasRun: boolean) => {
    setWithRuns((current) => {
      if (current.has(operationId) === hasRun) {
        return current;
      }
      const next = new Set(current);
      if (hasRun) {
        next.add(operationId);
      } else {
        next.delete(operationId);
      }
      return next;
    });
  }, []);
  if (getAppSessionToken() !== null) {
    return null;
  }
  const button = (
    <EditorButton
      aria-haspopup="dialog"
      onClick={(event: React.MouseEvent<HTMLElement>) =>
        setAnchor(event.currentTarget)
      }
    >
      {t("screen_editor.inspectRun")}
    </EditorButton>
  );
  return (
    <>
      {operations.map((operation) => (
        <RuntimeOperationRunProbe
          key={operation.id}
          operationId={operation.id}
          onChange={reportRun}
        />
      ))}
      {withRuns.size > 0 && host ? createPortal(button, host) : null}
      {withRuns.size > 0 && host === undefined ? (
        <FlexRow justify="flex-end" sx={{ px: SPACING.xl, pt: SPACING.md }}>
          {button}
        </FlexRow>
      ) : null}
      <Popover
        open={anchor !== null}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        placement="bottom-right"
      >
        <FlexColumn gap={SPACING.md} sx={{ p: SPACING.lg }}>
          {operations
            .filter((operation) => withRuns.has(operation.id))
            .map((operation) => (
              <RuntimeOperationRunLink
                key={operation.id}
                operationId={operation.id}
                name={operation.name}
              />
            ))}
        </FlexColumn>
      </Popover>
    </>
  );
}

function RuntimeOperationRunProbe({
  operationId,
  onChange
}: {
  operationId: string;
  onChange: (operationId: string, hasRun: boolean) => void;
}): null {
  const hasRun = Boolean(useAppOperationRun(operationId).runId);
  useEffect(() => {
    onChange(operationId, hasRun);
  }, [hasRun, onChange, operationId]);
  return null;
}

function RuntimeOperationRunLink({
  operationId,
  name
}: {
  operationId: string;
  name: string;
}): React.ReactElement | null {
  const { t } = useTranslation();
  const { runId, traceIncomplete } = useAppOperationRun(operationId);
  const { openRunInspection } = useRunInspection();
  if (!runId) {
    return null;
  }
  return (
    <FlexColumn gap={SPACING.micro}>
      <FlexRow gap={SPACING.lg} align="center" justify="space-between">
        <Caption>{name}</Caption>
        <FlexRow gap={SPACING.xs} align="center">
          <EditorButton onClick={() => openRunInspection({ runId })}>
            {t("i18n-next8.appBuilder.runtime.viewTrace")}
          </EditorButton>
          <AskRunAgentButton runId={runId} />
        </FlexRow>
      </FlexRow>
      {traceIncomplete ? (
        <Caption color="secondary">
          {t("i18n-next8.appBuilder.runtime.browserActivityMissing")}
        </Caption>
      ) : null}
    </FlexColumn>
  );
}

/**
 * Surfaces the active invocation's error as a dismissible banner pinned to the
 * top of the app's scroll container. Errors belong to an invocation, so the
 * next run replaces the banner and dismissing it clears the invocation's error.
 */
const RuntimeErrorBanner: React.FC = () => {
  const { store, operations } = useAppRuntimeContext();
  const activeInvocation = useRuntimeSelector(
    (state) => state.activeInvocation
  );
  const invocations = useRuntimeSelector((state) => state.invocations);
  const errors = operations.flatMap((operation) => {
    const invocationId = activeInvocation[operation.id];
    const error = invocationId ? invocations[invocationId]?.error : undefined;
    return error && invocationId
      ? [
          {
            invocationId,
            operationId: operation.id,
            name: operation.name,
            error
          }
        ]
      : [];
  });

  if (errors.length === 0) return null;
  return (
    <Box
      sx={{
        position: "sticky",
        top: 0,
        zIndex: Z_INDEX.sticky,
        px: SPACING.xl,
        pt: SPACING.md
      }}
    >
      {errors.map(({ invocationId, operationId, name, error }) => (
        <AlertBanner
          key={invocationId}
          severity="error"
          action={
            <RuntimeErrorActions
              {...{ operationId, invocationId, name, error }}
            />
          }
          onClose={() =>
            store.getState().dispatchEvent({
              type: "invocationError",
              invocationId,
              error: ""
            })
          }
        >
          {`${name || operationId}: ${error}`}
        </AlertBanner>
      ))}
    </Box>
  );
};

/**
 * Renders a published app reactively: Puck's <Render> draws the layout while the
 * runtime context streams workflow outputs into bound widgets and turns widget
 * events into workflow runs.
 */
const AppRuntimeView: React.FC<AppRuntimeViewProps> = ({
  workflow,
  data,
  document,
  application,
  instanceId,
  previewDraft,
  selectedRunId,
  onSelectRun,
  onInstanceReady,
  onAdvanced,
  workflowOverrides,
  scriptOverrides,
  scriptRunner,
  runActionsHost
}) => {
  const appConfig = useAppConfig();
  const { t } = useTranslation();
  const resolvingInstance = Boolean(
    application &&
    !instanceId &&
    !previewDraft &&
    onInstanceReady &&
    getAppSessionToken() === null
  );
  const runtime = useAppRuntime(workflow, false, {
    deferInitialization: resolvingInstance,
    document,
    application,
    instanceId,
    previewDraft,
    workflowOverrides,
    scriptOverrides,
    scriptRunner
  });
  useEffect(() => {
    if (runtime.instance) {
      onInstanceReady?.(runtime.instance);
    }
  }, [runtime.instance, onInstanceReady]);
  // A chat app runs as a conversation with its agent. The page stays one
  // click away while the chat presentation is new.
  const [showPage, setShowPage] = useState(false);
  const runDocument = runtime.document ?? document;
  const chatLayout = React.useMemo(
    () =>
      runDocument?.presentation === "chat" ? chatAppLayout(runDocument) : null,
    [runDocument]
  );
  if (runtime.instanceLoading)
    return <LoadingSpinner text={t("i18n-next8.appBuilder.runtime.loadingInstance")} />;
  const instanceError = runtime.instanceError ? (
    <AlertBanner
      severity="error"
      action={
        <>
          <EditorButton onClick={() => void runtime.reloadInstance?.()}>
            {t("i18n-next8.appBuilder.runtime.reloadInstance")}
          </EditorButton>
          <ReportBugButton
            context={{
              source: "operation-failure",
              summary: "App instance could not be saved",
              errorText: runtime.instanceError
            }}
          />
        </>
      }
    >
      {runtime.instanceError}
    </AlertBanner>
  ) : null;
  if (instanceError && !runtime.instance) {
    return instanceError;
  }
  // Resolve the workspace identity before widgets seed inputs or queue writes.
  if (resolvingInstance) {
    return <LoadingSpinner text={t("i18n-next8.appBuilder.runtime.openingInstance")} />;
  }
  return (
    <AppRuntimeContext.Provider value={runtime}>
      <Box
        data-focus-id="app-runtime"
        className="appbuilder-runtime"
        // A size container, so the app root can query its own width.
        sx={{
          width: "100%",
          height: "100%",
          overflow: "auto",
          containerType: "inline-size"
        }}
      >
        {instanceError}
        {application && !previewDraft && getAppSessionToken() === null ? (
          <AppInstanceManager
            applicationId={application.id}
            latestVersion={application.version}
            onAdvanced={onAdvanced ?? (() => void runtime.reloadInstance?.())}
          />
        ) : null}
        {chatLayout && !showPage ? null : <RuntimeErrorBanner />}
        <RuntimeRunLinks host={runActionsHost} />
        {runtime.instanceId &&
        !previewDraft &&
        onSelectRun &&
        getAppSessionToken() === null ? (
          <AppRunHistory
            instanceId={runtime.instanceId}
            selectedRunId={selectedRunId ?? null}
            onSelect={onSelectRun}
          />
        ) : null}
        {chatLayout && runDocument && !showPage ? (
          <ChatAppView
            document={runDocument}
            layout={chatLayout}
            appRunId={runtime.instanceId ?? application?.id ?? workflow.id}
            title={
              typeof runDocument.ui.root.props?.title === "string"
                ? runDocument.ui.root.props.title
                : workflow.name
            }
            onShowPage={() => setShowPage(true)}
          />
        ) : (
          <>
            <FlexRow justify="flex-end" sx={{ px: SPACING.xl, pt: SPACING.md }}>
              <AppRestartButton />
              {chatLayout ? (
                <EditorButton variant="text" onClick={() => setShowPage(false)}>
                  {t("i18n-next8.appBuilder.chatApp.chatView")}
                </EditorButton>
              ) : null}
            </FlexRow>
            {/* The parser validates Puck data while leaving widget-specific props opaque. */}
            <RuntimeRender
              config={appConfig}
              data={
                runtime.document ? (runtime.document.ui as unknown as Data) : data
              }
            />
          </>
        )}
      </Box>
    </AppRuntimeContext.Provider>
  );
};

export default AppRuntimeView;
