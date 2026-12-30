/** @jsxImportSource @emotion/react */
// Ensure global MUI/Emotion type augmentations are loaded in the TS program
import type {} from "./theme";
import type {} from "./window";

// Early polyfills / globals must come before other imports.
import "./cryptoUUIDPolyfill";
// In the desktop app's cloud window, requests go to the cloud server (D27).
import "./lib/cloud/installCloudWindowFetch";
// `prismGlobal` (Prism core + 13 grammars) is NOT imported here: nothing on the
// boot path highlights code. Every consumer — CodeBlock, CodeHighlightPlugin,
// JSONRenderer, ToolCallRenderer — imports Prism and the grammars it needs
// itself, and all of them are behind a lazy chunk.
// Offer a reload when a new deploy replaced this tab's assets.
import "./lib/staleDeployPrompt";

import React, { Suspense, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { WebEditorHostProvider } from "./editor_host/webEditorHost";
import { useMenuHandler } from "./hooks/useIpcRenderer";
import type { CloudDocumentRef, MenuEventData } from "./window";
import ReactDOM from "react-dom/client";

import {
  Navigate,
  RouteObject,
  RouterProvider,
  createBrowserRouter
} from "react-router-dom";

import ErrorBoundary from "./ErrorBoundary";

import { LoadingSpinner } from "./components/ui_primitives";
import AppThemeRoot from "./components/themes/AppThemeRoot";

// Canonical cascade layer order and --nt-* tokens must load before any other stylesheet.
import "./styles/bootstrap.css";
import { queryClient } from "./queryClient";
import { TRPCProvider } from "./trpc/Provider";
import { useAssetStore } from "./stores/AssetStore";
import Login from "./components/Login";
import { consumePostLoginReturn } from "./utils/postLoginReturn";
import ProtectedRoute from "./components/ProtectedRoute";
import useAuth from "./stores/useAuth";
import { isElectron, isLocalhost } from "./lib/env";
import { loadRuntimeConfig, isAuthRequired } from "./lib/runtimeConfig";
import { initProductAnalytics } from "./lib/analytics";
import { startFunnelAnalytics } from "./lib/funnelAnalytics";
import { startSurfaceAnalytics } from "./lib/surfaceAnalytics";
import { initSupabaseFromConfig } from "./lib/supabaseClient";
import { initKeyListeners } from "./stores/KeyPressedStore";
import { isCloudWindow } from "./lib/cloud/cloudWindow";
import { isGuestPage } from "./lib/guestSession";
import { showCloudWindowDocument } from "./lib/cloud/openCloudDocument";
import { flushCloudWindow } from "./lib/cloud/cloudWindowClosing";
import { startOpenProjectSignal } from "./lib/websocket/openProjectSignal";
import { useSettingsStore } from "./stores/SettingsStore";
import useRemoteSettingsStore from "./stores/RemoteSettingStore";
import { loadMetadata, prefetchMetadata } from "./serverState/useMetadata";
import { useSeedDefaultModels } from "./hooks/useSeedDefaultModels";
import { useCustomNodeMetadata } from "./serverState/useCustomNodeMetadata";
import { WorkflowManagerProvider } from "./contexts/WorkflowManagerContext";
import KeyboardProvider from "./components/KeyboardProvider";
import { MenuProvider } from "./providers/MenuProvider";
import FallbackAlertHost from "./components/node_editor/FallbackAlertHost";
const DownloadManagerDialog = React.lazy(
  () => import("./components/hugging_face/DownloadManagerDialog")
);
const RunWarningDialog = React.lazy(
  () => import("./components/dialogs/RunWarningDialog")
);
const SearchProviderSetupDialog = React.lazy(
  () => import("./components/dialogs/SearchProviderSetupDialog")
);
const ProviderOnboardingDialog = React.lazy(
  () => import("./components/provider_onboarding/ProviderOnboardingDialog")
);
const ProviderSignInDialog = React.lazy(
  () => import("./components/provider_onboarding/ProviderSignInDialog")
);
const InstallRuntimePackageDialog = React.lazy(
  () => import("./components/packages/InstallRuntimePackageDialog")
);
const ProjectFolderMigrationHost = React.lazy(
  () => import("./components/projects/ProjectFolderMigrationHost")
);
const CloudTransferHost = React.lazy(
  () => import("./components/cloud/CloudTransferHost")
);
const AppUpdateHost = React.lazy(
  () => import("./components/updates/AppUpdateHost")
);
import GitHubStarPrompt from "./components/onboarding/GitHubStarPrompt";
import HelpDialogHost from "./components/content/Help/HelpDialogHost";
import GoogleDocImportDialog from "./editor_host/document/GoogleDocImportDialog";
import BugReportDialogHost from "./components/support/BugReportDialogHost";
import AnalyticsConsentPrompt from "./components/privacy/AnalyticsConsentPrompt";
import CommandMenuHost from "./components/menus/CommandMenuHost";
import ConfirmDialogHost from "./components/dialogs/ConfirmDialogHost";
import StaleDeployDialog from "./components/dialogs/StaleDeployDialog";
import ReportBugButton from "./components/support/ReportBugButton";
import { installConsoleCapture } from "./utils/consoleCapture";

import { installIpcLogBridge } from "./logging/ipcLogBridge";
import MobileClassProvider from "./components/MobileClassProvider";
import { registerAppRouter } from "./lib/appNavigation";
import { SkipLinks } from "./components/ui_primitives";

// Lazy-loaded route components for code splitting
const AcceptSharePage = React.lazy(
  () => import("./components/workflows/AcceptSharePage")
);
const GuestPage = React.lazy(() => import("./components/sharing/GuestPage"));
const AcceptDocumentSharePage = React.lazy(
  () => import("./components/sharing/AcceptDocumentSharePage")
);
const StoryboardReviewPage = React.lazy(
  () => import("./editor_host/storyboard/StoryboardReviewPage")
);
const PublicWorkflowPage = React.lazy(
  () => import("./components/workflows/PublicWorkflowPage")
);
const IntegrationLinkPage = React.lazy(
  () => import("./components/settings/IntegrationLinkPage")
);
const ModelsPage = React.lazy(
  () => import("./components/hugging_face/model_list/ModelsPage")
);
const PackagesPage = React.lazy(
  () => import("./components/packages/PackagesPage")
);
const WorkflowGraphView = React.lazy(
  () => import("./components/graph_view/WorkflowGraphView")
);
const AssetExplorer = React.lazy(
  () => import("./components/assets/AssetExplorer")
);
const CollectionsExplorer = React.lazy(
  () => import("./components/collections/CollectionsExplorer")
);
const TutorialsPage = React.lazy(
  () => import("./components/tutorials/TutorialsPage")
);
const ChainEditorPage = React.lazy(
  () => import("./components/chain_editor/ChainEditorPage")
);
const ExampleGamePlayView = React.lazy(
  () => import("./components/portal/ExampleGamePlayView")
);
const GamePlayerPage = React.lazy(
  () => import("./components/game/GamePlayerPage")
);
const CostsDashboard = React.lazy(
  () => import("./components/costs/CostsDashboard")
);
const ComponentPreview = React.lazy(
  () => import("./components/preview/ComponentPreview")
);
const TimelineRoute = React.lazy(
  () => import("./editor_host/timeline/components/TimelineRoute")
);
const SketchEditorPage = React.lazy(
  () => import("./editor_host/sketch/components/SketchEditorPage")
);
const CreativeCanvasPage = React.lazy(
  () => import("./components/workspace/CreativeCanvasRoute")
);
const WorkspaceShell = React.lazy(
  () => import("./components/workspace/WorkspaceShell")
);
// Studio — the beginner-facing agentic-video shell (see docs/agentic-video-product.md)
const StudioHome = React.lazy(() => import("./studio/StudioHome"));
const StudioLibraryPage = React.lazy(
  () => import("./studio/StudioLibraryPage")
);
const StudioStoryboardPage = React.lazy(
  () => import("./studio/StudioStoryboardPage")
);
const StudioScriptPage = React.lazy(() => import("./studio/StudioScriptPage"));
const StudioTimelinePage = React.lazy(
  () => import("./studio/StudioTimelinePage")
);
const StudioAccountPage = React.lazy(
  () => import("./studio/StudioAccountPage")
);
import {
  ChatThreadRedirect,
  ProjectFilesRedirect,
  SettingsRedirect,
  WorkflowEditorRedirect
} from "./components/workspace/RouteRedirects";
import { openSettingsTab } from "./components/workspace/openPageTab";
const LegacyAppRedirect = React.lazy(
  () => import("./components/applications/LegacyAppRedirect")
);
const PublicAppPage = React.lazy(
  () => import("./components/applications/PublicAppPage")
);
const OAuthConsentPage = React.lazy(
  () => import("./components/oauth/OAuthConsentPage")
);

// Defer frontend tool registrations until after initial render.
const registerFrontendTools = () => {
  import("./lib/tools/builtin").catch((error) => {
    console.error("Failed to register frontend tools:", error);
  });
};
import { useModelDownloadStore } from "./stores/ModelDownloadStore";

import { BORDER_RADIUS, SPACING, getSpacingPx } from "./components/ui_primitives";
installIpcLogBridge();

if (isLocalhost && !isGuestPage()) {
  useRemoteSettingsStore
    .getState()
    .fetchSettings()
    .catch((err) => console.error(err));
}

const NavigateToStart = () => {
  const state = useAuth((auth) => auth.state);
  const navigate = useNavigate();

  // The tabbed workspace is the app entry point for both returning and new
  // users; previously-open workflows are restored as tabs from localStorage
  // by the WorkspaceTabsStore, and the workspace's empty state is the
  // new-project surface for anyone with no tabs to restore.
  useEffect(() => {
    if (state === "init") {
      return;
    }
    if (!isAuthRequired() || state === "logged_in") {
      // A public share page that sent the user to sign in gets them back.
      const returnTo = state === "logged_in" ? consumePostLoginReturn() : null;
      navigate(returnTo ?? "/workspace", { replace: true });
    } else if (state === "logged_out" || state === "error") {
      navigate("/login", { replace: true });
    }
  }, [state, navigate]);

  return null;
};

function getRoutes() {
  const routes: RouteObject[] = [
    {
      path: "/",
      element: <NavigateToStart />
    },
    {
      path: "/dashboard",
      element: <Navigate to="/workspace" replace />
    },
    {
      // Legacy route — chat threads are workspace tabs now.
      path: "/chat/:thread_id?",
      element: (
        <ProtectedRoute>
          <ChatThreadRedirect />
        </ProtectedRoute>
      )
    },
    {
      path: "/welcome",
      element: <Navigate to="/workspace" replace />
    },
    {
      // Settings is a workspace tab now; the old route only redirects.
      path: "/settings",
      element: (
        <ProtectedRoute>
          <SettingsRedirect />
        </ProtectedRoute>
      )
    },
    {
      path: "/costs",
      element: (
        <ProtectedRoute>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              width: "100%",
              height: "100%"
            }}
          >
            <React.Suspense fallback={<LoadingSpinner />}>
              <CostsDashboard />
            </React.Suspense>
          </div>
        </ProtectedRoute>
      )
    },
    {
      path: "/login",
      element: <Login />
    },
    {
      // Legacy links keyed by workflow id. An app is its own resource now, so
      // these resolve to the app built on that workflow, or 404.
      path: "/miniapp/:workflowId",
      element: (
        <ProtectedRoute>
          <React.Suspense fallback={<LoadingSpinner />}>
            <LegacyAppRedirect />
          </React.Suspense>
        </ProtectedRoute>
      )
    },
    {
      // A mini app deployed to a hidden URL. Deliberately outside
      // `ProtectedRoute`: the whole point is that whoever has the link needs
      // no account. The page runs on a session minted from the token, which
      // reaches this one app's runs and nothing else.
      path: "/a/:token",
      element: (
        <React.Suspense fallback={<LoadingSpinner />}>
          <PublicAppPage />
        </React.Suspense>
      )
    },
    {
      // A workflow behind a public share link. Outside `ProtectedRoute` for
      // the same reason as `/a/:token`: whoever has the link may look without
      // an account. Copying it into an account asks for sign-in on the page.
      path: "/view/:token",
      element: (
        <React.Suspense fallback={<LoadingSpinner />}>
          <PublicWorkflowPage />
        </React.Suspense>
      )
    },
    {
      // A storyboard behind a review link. Outside `ProtectedRoute` like
      // `/view/:token`: whoever has the link plays the board without an
      // account, read-only.
      path: "/review/:token",
      element: (
        <React.Suspense fallback={<LoadingSpinner />}>
          <StoryboardReviewPage />
        </React.Suspense>
      )
    },
    {
      // A document behind a guest link. Outside `ProtectedRoute`: people
      // without an account join here with a name.
      path: "/guest/:link",
      element: (
        <React.Suspense fallback={<LoadingSpinner />}>
          <GuestPage />
        </React.Suspense>
      )
    },
    {
      path: "/share/:token",
      element: (
        <ProtectedRoute>
          <React.Suspense fallback={<LoadingSpinner />}>
            <AcceptSharePage />
          </React.Suspense>
        </ProtectedRoute>
      )
    },
    {
      // Redeems a share link for a storyboard, script, timeline, sketch, app
      // or JS script, then opens it in the workspace.
      path: "/share/document/:token",
      element: (
        <ProtectedRoute>
          <React.Suspense fallback={<LoadingSpinner />}>
            <AcceptDocumentSharePage />
          </React.Suspense>
        </ProtectedRoute>
      )
    },
    {
      // The confirmation page for a bot-initiated account link; the bridge
      // hands this URL to the user in the chat.
      path: "/integrations/link",
      element: (
        <ProtectedRoute>
          <React.Suspense fallback={<LoadingSpinner />}>
            <IntegrationLinkPage />
          </React.Suspense>
        </ProtectedRoute>
      )
    },
    {
      path: "/editor",
      element: <NavigateToStart />
    },
    {
      // Lands here from the AS's `GET /oauth/authorize` redirect — the SPA
      // half of the consent step in docs/mcp-oauth-design.md.
      path: "/oauth/consent",
      element: (
        <ProtectedRoute>
          <React.Suspense fallback={<LoadingSpinner />}>
            <OAuthConsentPage />
          </React.Suspense>
        </ProtectedRoute>
      )
    },
    {
      path: "assets",
      element: (
        <ProtectedRoute>
          <AssetExplorer />
        </ProtectedRoute>
      )
    },
    {
      path: "collections",
      element: (
        <ProtectedRoute>
          <CollectionsExplorer />
        </ProtectedRoute>
      )
    },
    {
      path: "tutorials",
      element: (
        <ProtectedRoute>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              width: "100%",
              height: "100%"
            }}
          >
            <React.Suspense fallback={<LoadingSpinner />}>
              <TutorialsPage />
            </React.Suspense>
          </div>
        </ProtectedRoute>
      )
    },
    {
      path: "editor/:workflow",
      element: (
        <ProtectedRoute>
          <WorkflowEditorRedirect />
        </ProtectedRoute>
      )
    },
    {
      path: "models",
      element: (
        <ProtectedRoute>
          <ModelsPage />
        </ProtectedRoute>
      )
    },
    {
      path: "packages",
      element: (
        <ProtectedRoute>
          <PackagesPage />
        </ProtectedRoute>
      )
    },
    {
      // The folder management page is gone: a project's folder is its Files
      // section.
      path: "workspaces",
      element: (
        <ProtectedRoute>
          <ProjectFilesRedirect />
        </ProtectedRoute>
      )
    },
    {
      path: "graph/:workflowId",
      element: <WorkflowGraphView />
    },
    {
      path: "chain/:workflowId?",
      element: (
        <ProtectedRoute>
          <div
            className="page-enter"
            style={{
              display: "flex",
              flexDirection: "column",
              width: "100%",
              height: "100%"
            }}
          >
            <SkipLinks />
            <ChainEditorPage />
          </div>
        </ProtectedRoute>
      )
    },
    {
      path: "/timeline/:sequenceId",
      element: (
        <ProtectedRoute>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              width: "100%",
              height: "100%"
            }}
          >
            <SkipLinks />
            <React.Suspense fallback={<LoadingSpinner />}>
              <TimelineRoute />
            </React.Suspense>
          </div>
        </ProtectedRoute>
      )
    },
    {
      path: "/sketch/:documentId",
      element: (
        <ProtectedRoute>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              width: "100%",
              height: "100%"
            }}
          >
            <SkipLinks />
            <React.Suspense fallback={<LoadingSpinner />}>
              <SketchEditorPage />
            </React.Suspense>
          </div>
        </ProtectedRoute>
      )
    },
    {
      // Creative canvas prototype: a free board stored in this browser.
      path: "/canvas/:canvasId",
      element: (
        <ProtectedRoute>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              width: "100%",
              height: "100%"
            }}
          >
            <SkipLinks />
            <React.Suspense fallback={<LoadingSpinner />}>
              <CreativeCanvasPage />
            </React.Suspense>
          </div>
        </ProtectedRoute>
      )
    },
    // Studio: the beginner shell for agentic video creation. Two creation
    // paths (storyboard, script) that both finish in the timeline editor.
    ...(
      [
        { path: "/studio", el: <StudioHome /> },
        { path: "/studio/library", el: <StudioLibraryPage /> },
        { path: "/studio/storyboard/:boardId", el: <StudioStoryboardPage /> },
        { path: "/studio/script/:scriptId", el: <StudioScriptPage /> },
        { path: "/studio/timeline/:sequenceId", el: <StudioTimelinePage /> },
        { path: "/studio/account", el: <StudioAccountPage /> }
      ] as const
    ).map(({ path, el }) => ({
      path,
      element: (
        <ProtectedRoute>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              width: "100%",
              height: "100%"
            }}
          >
            <SkipLinks />
            <React.Suspense fallback={<LoadingSpinner />}>{el}</React.Suspense>
          </div>
        </ProtectedRoute>
      )
    })),
    {
      // Shipped example games, opened in a new tab from the Examples page.
      path: "/game/example/:slug",
      element: (
        <ProtectedRoute>
          <React.Suspense fallback={<LoadingSpinner />}>
            <ExampleGamePlayView />
          </React.Suspense>
        </ProtectedRoute>
      )
    },
    {
      path: "/game/:gameId",
      element: (
        <ProtectedRoute>
          <React.Suspense fallback={<LoadingSpinner />}>
            <GamePlayerPage />
          </React.Suspense>
        </ProtectedRoute>
      )
    },
    {
      // New tabbed-document workspace (in progress). Lives alongside the
      // existing routes; will become the default once all document types
      // are wired. See docs/superpowers/specs/2026-05-30-tabbed-workspace-modes-design.md
      path: "/workspace",
      element: (
        <ProtectedRoute>
          <div
            className="page-enter"
            style={{
              display: "flex",
              flexDirection: "column",
              width: "100%",
              height: "100%"
            }}
          >
            <SkipLinks />
            <React.Suspense fallback={<LoadingSpinner />}>
              <WorkspaceShell />
            </React.Suspense>
          </div>
        </ProtectedRoute>
      )
    }
  ];

  if (isLocalhost) {
    // Component preview routes for isolated documentation screenshots
    routes.push({
      path: "/preview/:component?",
      element: <ComponentPreview />
    });
  }

  routes.forEach((route) => {
    route.ErrorBoundary = ErrorBoundary;
  });

  return routes satisfies RouteObject[];
}

useAssetStore.getState().setQueryClient(queryClient);
useModelDownloadStore.getState().setQueryClient(queryClient);

// Handle hash route for packaged Electron apps
// When loading index.html#/path, convert hash to regular route
const handleHashRoute = () => {
  const hash = window.location.hash;
  if (hash && hash.startsWith("#/")) {
    // Convert hash route to regular route
    // e.g., #/miniapp/workflowId -> /miniapp/workflowId
    const route = hash.slice(1); // Remove the leading #
    window.history.replaceState(null, "", route);
  }
};
handleHashRoute();

const router = createBrowserRouter(getRoutes());
// Expose the router singleton to components rendered outside the router tree
// (global dialogs), so they can navigate without the useNavigate hook.
registerAppRouter(router);
const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("Root element #root not found");
const root = ReactDOM.createRoot(rootElement);

/**
 * Routes Electron menu/tray actions into the app.
 *
 * "Settings" opens the in-app settings tab (the desktop shell sends an
 * `openSettings` menu event instead of opening a separate window); the tab
 * opens and the router singleton focuses the workspace, which works from any
 * route. "Snap to Grid" toggles the editor setting, and the setting is mirrored
 * back so the View menu checkbox matches whichever surface changed it.
 */
/**
 * Merges the user's custom nodes (JS scripts flagged for the node menu) into
 * the metadata store. It lives here because the hook needs the tRPC provider,
 * which the app root renders.
 */
const CustomNodeMetadataBridge = () => {
  useCustomNodeMetadata();
  return null;
};

/**
 * Pins the first usable model of a connected provider as the default language
 * and image model, once, and starts the chat on it. Rendered only after
 * sign-in because it queries the model catalog.
 */
const SeedDefaultModelsBridge = () => {
  useSeedDefaultModels();
  return null;
};

const MenuNavigationBridge = () => {
  const snapToGrid = useSettingsStore((state) => state.settings.snapToGrid);
  const setSnapToGrid = useSettingsStore((state) => state.setSnapToGrid);

  const handleMenuEvent = useCallback(
    (data: MenuEventData) => {
      if (data.type === "openSettings") {
        openSettingsTab();
      }
      if (data.type === "toggleSnapToGrid") {
        setSnapToGrid(!useSettingsStore.getState().settings.snapToGrid);
      }
    },
    [setSnapToGrid]
  );
  useMenuHandler(handleMenuEvent);

  useEffect(() => {
    window.api?.setMenuSnapToGrid?.(snapToGrid);
  }, [snapToGrid]);

  return null;
};

/**
 * The desktop app's cloud window (D27): takes the documents the local window
 * asked for and opens each as a tab, now and for every later one.
 */
let cloudWindowPending: Promise<CloudDocumentRef[]> | null = null;

const CloudWindowBridge = () => {
  useEffect(() => {
    const cloud = window.api?.cloud;
    if (!cloud) {
      return;
    }
    const show = (document: CloudDocumentRef): void => {
      showCloudWindowDocument(document);
      if (!router.state.location.pathname.startsWith("/workspace")) {
        void router.navigate("/workspace");
      }
    };
    const unsubscribe = cloud.onWindowDocument(show);
    const unsubscribeClosing = cloud.onWindowClosing((requestId) => {
      void flushCloudWindow()
        .then((success) => cloud.windowFlushed(requestId, success))
        .catch((error: unknown) => console.error("Could not report the cloud draft flush", error));
    });
    // Taken once per page: the main process hands them over only once.
    cloudWindowPending ??= cloud.windowReady();
    void cloudWindowPending.then((documents) => documents.forEach(show));
    return () => {
      unsubscribe();
      unsubscribeClosing();
    };
  }, []);
  return null;
};

const AppWrapper = ({ configReady }: { configReady: Promise<unknown> }) => {
  const { t } = useTranslation();
  const [status, setStatus] = useState<string>("pending");
  const [metadataError, setMetadataError] = useState<string>("");
  const [configLoaded, setConfigLoaded] = useState(false);
  const authState = useAuth((s) => s.state);

  // Allow dev-only test pages to render without backend metadata
  const isDevTestRoute =
    isLocalhost &&
    ["/graph", "/preview"].some((p) =>
      window.location.pathname.startsWith(p)
    );

  // A deployed app's public page has no account and never will, so the
  // logged-out branch below would leave it without node metadata — which the
  // runtime needs to decide what a widget renders and what can run in the
  // browser. A public workflow link needs it to draw the graph's nodes.
  // `/api/nodes/metadata` carries no per-user data and is served without
  // auth, so these routes load it like any signed-in page does.
  const isPublicLinkRoute = ["/a/", "/view/", "/guest/"].some((prefix) =>
    window.location.pathname.startsWith(prefix)
  );

  useEffect(() => {
    // Register frontend tools after initial render
    registerFrontendTools();
  }, []);

  useEffect(() => {
    let active = true;
    configReady.then(() => {
      if (active) setConfigLoaded(true);
    });
    return () => {
      active = false;
    };
  }, [configReady]);

  useEffect(() => {
    // The auth-mode decision below depends on runtime config; wait for it so a
    // Supabase backend isn't hit with an unauthenticated metadata request.
    if (!configLoaded) {
      return;
    }

    // When auth is enforced, wait until the user is logged in before fetching
    // metadata. When logged out, skip metadata so the router can render and
    // redirect to /login.
    if (isAuthRequired() && authState !== "logged_in" && !isPublicLinkRoute) {
      if (authState === "logged_out" || authState === "error") {
        setStatus("logged_out");
      }
      return;
    }

    loadMetadata()
      .then((data) => {
        setStatus(data);
      })
      .catch((error) => {
        console.error("Failed to load metadata:", error);
        setMetadataError(
          error instanceof Error ? error.message : String(error)
        );
        setStatus("error");
      });
  }, [authState, configLoaded, isPublicLinkRoute]);

  const shouldRenderRouter =
    isDevTestRoute || status === "success" || status === "logged_out";

  return (
    <React.StrictMode>
      <TRPCProvider>
        <MobileClassProvider>
          <MenuProvider>
            <MenuNavigationBridge />
            {status === "success" && isCloudWindow() && <CloudWindowBridge />}
            {!isGuestPage() && <CustomNodeMetadataBridge />}
            <WorkflowManagerProvider queryClient={queryClient}>
              <KeyboardProvider active={true}>
                  {status === "success" && !isGuestPage() && (
                    <SeedDefaultModelsBridge />
                  )}
                  {status === "pending" && !isDevTestRoute && (
                    <div
                      role="status"
                      aria-label={t("i18n-next117.bootstrap.loadingNodeTool")}
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        justifyContent: "center",
                        alignItems: "center",
                        height: "100vh",
                        gap: getSpacingPx(SPACING.xl)
                      }}
                    >
                      <LoadingSpinner size="large" />
                      <span
                        style={{
                          color: "var(--palette-text-secondary)",
                          fontSize: "var(--fontSizeNormal)"
                        }}
                      >
                        {t("i18n-next117.bootstrap.loadingNodeTool")}
                      </span>
                    </div>
                  )}
                  {status === "error" && !isDevTestRoute && (
                    <div
                      role="alert"
                      style={{
                        display: "flex",
                        justifyContent: "center",
                        alignItems: "center",
                        height: "100vh",
                        flexDirection: "column",
                        gap: getSpacingPx(SPACING.lg)
                      }}
                    >
                      <span
                        style={{
                          color: "var(--palette-text-primary)",
                          fontSize: "var(--fontSizeNormal)"
                        }}
                      >
                        {t("i18n-next117.bootstrap.metadataError")}
                      </span>
                      <button
                        type="button"
                        onClick={() => window.location.reload()}
                        style={{
                          padding: `${getSpacingPx(SPACING.md)} ${getSpacingPx(SPACING.xl)}`,
                          borderRadius: BORDER_RADIUS.md,
                          border: "1px solid var(--palette-divider)",
                          backgroundColor: "transparent",
                          color: "var(--palette-text-primary)",
                          cursor: "pointer",
                          fontSize: "var(--fontSizeNormal)"
                        }}
                      >
                        {t("i18n-next117.bootstrap.refreshPage")}
                      </button>
                      <ReportBugButton
                        variant="outlined"
                        label={t("i18n-next117.bootstrap.reportBug")}
                        context={{
                          source: "app-crash",
                          summary: "Error loading application metadata",
                          errorText: metadataError
                        }}
                      />
                    </div>
                  )}
                  {/* Render RouterProvider only when metadata is successfully loaded */}
                  {shouldRenderRouter && (
                    <>
                      <Suspense
                        fallback={
                          <div
                            role="status"
                            aria-label={t("i18n-next117.bootstrap.loading")}
                            style={{
                              display: "flex",
                              flexDirection: "column",
                              justifyContent: "center",
                              alignItems: "center",
                              height: "100vh",
                              width: "100%",
                              gap: getSpacingPx(SPACING.xl)
                            }}
                          >
                            <LoadingSpinner size="large" />
                            <span
                              style={{
                                color: "var(--palette-text-secondary)",
                                fontSize: "var(--fontSizeNormal)"
                              }}
                            >
                              {t("i18n-next117.bootstrap.preparingWorkspace")}
                            </span>
                          </div>
                        }
                      >
                        <WebEditorHostProvider><RouterProvider router={router} /></WebEditorHostProvider>
                      </Suspense>
                      <FallbackAlertHost />
                      <DownloadManagerDialog />
                      <RunWarningDialog />
                      <SearchProviderSetupDialog />
                      <ProviderOnboardingDialog />
                      <ProviderSignInDialog />
                      <InstallRuntimePackageDialog />
                      {/* These act on an account's own library. */}
                      {!isGuestPage() && (
                        <>
                          <ProjectFolderMigrationHost />
                          <CloudTransferHost />
                          <GitHubStarPrompt />
                          <CommandMenuHost />
                          <GoogleDocImportDialog />
                        </>
                      )}
                      {isElectron && !isCloudWindow() && (
                        <Suspense fallback={null}>
                          <AppUpdateHost />
                        </Suspense>
                      )}
                      <ConfirmDialogHost />
                      <AnalyticsConsentPrompt />
                    </>
                  )}
                  {/* Outside the router gate: a boot failure is exactly when
                      someone needs to report a bug. */}
                  <BugReportDialogHost />
                  <HelpDialogHost />
                  <StaleDeployDialog />
              </KeyboardProvider>
            </WorkflowManagerProvider>
          </MenuProvider>
        </MobileClassProvider>
      </TRPCProvider>
    </React.StrictMode>
  );
};

// Record console output and uncaught errors from the first line on, so a bug
// report can carry them without the reporter having had devtools open.
installConsoleCapture();

// Start the largest boot payload (node metadata) immediately so its download
// overlaps the runtime-config round-trip below instead of running after it.
prefetchMetadata();

// Learn auth mode and Supabase credentials from the backend before wiring up
// the client and auth, so the frontend reflects the server's configuration
// without any build-time VITE_* values.
const configReady = loadRuntimeConfig().then((config) => {
  initSupabaseFromConfig(config);
  useAuth.getState().initialize();
  initKeyListeners();
  // The server watches the folder of the project this client has open.
  if (!isGuestPage()) {
    startOpenProjectSignal();
  }
  // Opt-in analytics: sends nothing until Settings → Privacy grants consent.
  initProductAnalytics();
  startSurfaceAnalytics();
  startFunnelAnalytics();
  // Wire live editor-host services for imperative creative-canvas callers
  // (e.g. openStoryboardOnCanvas, drawCanvasPicture) without delaying boot.
  void import("./components/workspace/creativeCanvasHostBridge").then((bridge) =>
    bridge.registerWebCreativeCanvasHost()
  );
  return config;
});
configReady.catch((err) => console.error(err));

// Render the shell right away — the loading spinner appears without waiting on
// the /api/config round-trip. AppWrapper holds back the router (and any
// auth-mode metadata decision) until `configReady` resolves.
root.render(
  <AppThemeRoot>
    <AppWrapper configReady={configReady} />
  </AppThemeRoot>
);
