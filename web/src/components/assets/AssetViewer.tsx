import { useEffect, useState, useRef, useCallback, useMemo, memo } from "react";
import { useTranslation } from "react-i18next";
import {
  EditorButton,
  Dialog,
  Text,
  SPACING,
  OverlayLayerProvider
} from "../ui_primitives";
//icons
import { ContentCopyIcon, CheckIcon, CompareIcon, EditOutlinedIcon as EditIcon, InfoOutlinedIcon, AccountTreeIcon, AutoFixHighOutlinedIcon, DownloadIcon, MoreVertIcon } from "@nodetool-ai/ui/icons";
import AssetFilmstrip from "./AssetFilmstrip";
import { TransformWithWorkflowView } from "./TransformWithWorkflowDialog";
import { transformSourceFromAsset } from "./transformWorkflow";
import AssetInfoPanel from "../context_menus/AssetInfoPanel";
import AssetFileStatus from "./AssetFileStatus";
import { ImageComparer } from "../widgets";
//
//components
//store
import { Asset } from "../../stores/ApiTypes";
import { useWorkspaceTabsStore } from "../../stores/WorkspaceTabsStore";
//utils
import useAssets from "../../serverState/useAssets";
import { useAssetDownload } from "../../hooks/assets/useAssetDownload";
import { useAssetNavigation } from "../../hooks/assets/useAssetNavigation";
import { useSwipePager } from "../../hooks/assets/useSwipePager";
import { useAssetDisplay } from "../../hooks/assets/useAssetDisplay";
import { useEditVideoAsset } from "../../hooks/useEditVideoAsset";
import { useOpenAssetWorkflow } from "../../hooks/useOpenAssetWorkflow";
import { useNavigate } from "react-router-dom";
import { isElectron } from "../../utils/browser";
import {
  copyTooltip,
  editActionFor,
  filmstripWindow,
  viewerMedia
} from "./assetViewerModel";
import {
  copyAssetToClipboard,
  isClipboardSupported
} from "../../utils/clipboardUtils";
import {
  ToolbarIconButton,
  CloseButton,
  DownloadButton,
  FlexRow,
  EditorMenu,
  FloatingToolbar,
  MenuItemPrimitive,
  ToolbarDivider
} from "../ui_primitives";
import "./AssetViewer.css";

// A drag that starts on these belongs to them: player controls, sliders,
// the 3D view's orbit, and a zoomed image's pan.
const SWIPE_EXCLUDED = "input, textarea, [role=slider], .controls, canvas, [data-zoomed=true]";
const FLOATING_Z_INDEX = 10003;

type AssetViewerProps = {
  asset?: Asset;
  sortedAssets?: Asset[];
  url?: string;
  open: boolean;
  contentType?: string;
  /**
   * Text to lay over the media, keyed by asset id. A caller that knows what an
   * asset means in its own surface — the shot a still belongs to, say — says so
   * here; the viewer itself has only the asset record.
   */
  captions?: Record<string, string>;
  /**
   * Ids of records a caller built for media that is not in the library, such
   * as a shipped style sample. They have nothing to edit or describe, so the
   * edit and info actions are hidden for them.
   */
  detachedIds?: ReadonlySet<string>;
  /**
   * The actions the caller's own surface offers on the asset on screen, shown
   * at the start of the toolbar. A gallery opened from a storyboard shot puts
   * the shot's toolbar here, so the viewer offers what the shot card offers
   * rather than only what any asset has. Called again as the creator pages
   * through, and may return nothing for an asset it has no actions for.
   */
  renderActions?: (asset: Asset) => React.ReactNode;
  onClose: () => void;
};

/** One of the viewer's own actions, shown as a button or a menu item. */
interface ViewerAction {
  key: string;
  label: string;
  icon: React.ReactNode;
  menuIcon: React.ReactNode;
  onClick: () => void;
}

/** Thumbnails shown on each side of the current asset. */
const FILMSTRIP_NEIGHBOURS = 5;

const AssetViewer: React.FC<AssetViewerProps> = (props) => {
  const { t } = useTranslation("translation", { keyPrefix: "i18n-next27" });
  // The transform action's label is shared with the editors, outside this
  // viewer's key prefix.
  const { t: tShared } = useTranslation();
  const {
    asset,
    sortedAssets,
    url,
    open,
    contentType,
    captions,
    detachedIds,
    renderActions,
    onClose: handleClose
  } = props;

  const containerRef = useRef<HTMLDivElement>(null);
  const [currentAsset, setCurrentAsset] = useState<Asset | undefined>(asset);
  const [currentIndex, setCurrentIndex] = useState<number | null>(null);

  // Info panel (asset metadata, incl. the prompt that produced the asset)
  const [showInfo, setShowInfo] = useState(false);
  const toggleInfo = useCallback(() => setShowInfo((v) => !v), []);

  // Compare mode state
  const [compareMode, setCompareMode] = useState(false);
  const [compareAssetA, setCompareAssetA] = useState<Asset | null>(null);
  const [compareAssetB, setCompareAssetB] = useState<Asset | null>(null);

  // Editing opens the asset in a workspace tab (image → sketch editor,
  // model3d → 3D editor), retiring the legacy /assets/edit route.
  const openTab = useWorkspaceTabsStore((state) => state.openTab);
  const navigate = useNavigate();
  const { folderFiles, projectId } = useAssets();
  const editVideoAsset = useEditVideoAsset(projectId);

  // Reset compare mode when viewer closes
  useEffect(() => {
    if (!open) {
      setCompareMode(false);
      setCompareAssetA(null);
      setCompareAssetB(null);
      setShowInfo(false);
    }
  }, [open]);

  const assetsToUse = useMemo(
    () => sortedAssets || folderFiles || [],
    [sortedAssets, folderFiles]
  );

  const { handleDownload } = useAssetDownload({ currentAsset, url });

  const media = useMemo(
    () => viewerMedia(currentAsset, url, contentType),
    [currentAsset, url, contentType]
  );
  const editAction = useMemo(
    () => editActionFor(currentAsset, media),
    [currentAsset, media]
  );

  const imageAssets = useMemo(
    () => assetsToUse.filter((a) => a.content_type?.startsWith("image/")),
    [assetsToUse]
  );
  const canCompare = media.isImage && imageAssets.length >= 2;

  // Compare mode handlers
  const startCompareMode = useCallback(() => {
    if (currentAsset) {
      setCompareMode(true);
      setCompareAssetA(currentAsset);
      setCompareAssetB(null);
    }
  }, [currentAsset]);

  const cancelCompareMode = useCallback(() => {
    setCompareMode(false);
    setCompareAssetA(null);
    setCompareAssetB(null);
  }, []);

  const selectAssetForCompare = useCallback(
    (selectedAsset: Asset) => {
      if (!compareMode) {
        return;
      }
      if (compareAssetA && selectedAsset.id !== compareAssetA.id) {
        setCompareAssetB(selectedAsset);
      }
    },
    [compareMode, compareAssetA]
  );

  const exitCompareView = useCallback(() => {
    setCompareAssetB(null);
  }, []);

  const handleEdit = useCallback(() => {
    if (!currentAsset || !editAction) {
      return;
    }
    if (editAction.kind === "video") {
      void editVideoAsset(currentAsset);
    } else {
      openTab({
        type: editAction.tabType,
        ref: currentAsset.id,
        mode: "edit",
        title: editAction.title,
        projectId: currentAsset.project_id ?? projectId
      });
      navigate("/workspace");
    }
    handleClose();
  }, [
    currentAsset,
    editAction,
    editVideoAsset,
    openTab,
    navigate,
    handleClose,
    projectId
  ]);

  const { openWorkflow } = useOpenAssetWorkflow();
  const handleOpenWorkflow = useCallback(() => {
    if (currentAsset?.workflow_id) {
      void openWorkflow(currentAsset);
      handleClose();
    }
  }, [currentAsset, openWorkflow, handleClose]);

  // Copy to clipboard state and handler
  const [copied, setCopied] = useState(false);

  // The source is fixed when the dialog opens, so stepping through the
  // filmstrip behind it does not change what the run takes.
  const [transformAsset, setTransformAsset] = useState<Asset | null>(null);
  const transformSource = useMemo(
    () => (currentAsset ? transformSourceFromAsset(currentAsset) : null),
    [currentAsset]
  );
  const handleTransform = useCallback(() => {
    if (currentAsset) {
      setTransformAsset(currentAsset);
    }
  }, [currentAsset]);
  const copiedTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleCopyToClipboard = useCallback(async () => {
    const assetSrc = currentAsset?.get_url || url;
    const assetContentType = currentAsset?.content_type || contentType;
    const assetName = currentAsset?.name;

    if (!assetSrc || !assetContentType) {
      return;
    }

    try {
      await copyAssetToClipboard(assetContentType, assetSrc, assetName);
      setCopied(true);
      // Clear any existing timeout before setting a new one
      if (copiedTimeoutRef.current) {
        clearTimeout(copiedTimeoutRef.current);
      }
      copiedTimeoutRef.current = setTimeout(() => setCopied(false), 2000);
    } catch (error) {
      console.error("Failed to copy to clipboard:", error);
    }
  }, [
    currentAsset?.get_url,
    currentAsset?.content_type,
    currentAsset?.name,
    url,
    contentType
  ]);

  const handleChangeAsset = useCallback(
    (index: number) => {
      if (!assetsToUse) {
        return;
      }
      const newAsset = assetsToUse[index];
      requestAnimationFrame(() => {
        setCurrentAsset(newAsset);
      });
      setCurrentIndex(index);
    },
    [assetsToUse]
  );

  // Cleanup copied timeout on unmount
  useEffect(() => {
    return () => {
      if (copiedTimeoutRef.current) {
        clearTimeout(copiedTimeoutRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (asset) {
      setCurrentAsset(asset);
      const index = assetsToUse?.findIndex((item) => item.id === asset.id);
      setCurrentIndex(index !== undefined && index !== -1 ? index : null);
    }
  }, [asset, assetsToUse]);

  useAssetNavigation({
    open,
    assets: assetsToUse,
    currentIndex,
    prevNextAmount: FILMSTRIP_NEIGHBOURS,
    onChangeIndex: handleChangeAsset
  });
  const [moreButton, setMoreButton] = useState<HTMLButtonElement | null>(
    null
  );
  const [moreOpen, setMoreOpen] = useState(false);
  const openMore = useCallback(() => setMoreOpen(true), []);
  const closeMore = useCallback(() => setMoreOpen(false), []);
  const caption = currentAsset ? captions?.[currentAsset.id] : undefined;
  const callerActions =
    renderActions && currentAsset && !compareMode
      ? renderActions(currentAsset)
      : null;
  const inLibrary = !(currentAsset && detachedIds?.has(currentAsset.id));

  const { component: assetViewer } = useAssetDisplay({
    asset: currentAsset,
    url,
    contentType
  });

  // Handle clicking a thumbnail - either navigate or select for compare
  const handleThumbnailClick = useCallback(
    (thumbnailAsset: Asset, assetIndex: number) => {
      if (compareMode && !compareAssetB) {
        // In compare mode - select second asset
        selectAssetForCompare(thumbnailAsset);
      } else {
        // Normal mode - navigate to asset
        handleChangeAsset(assetIndex);
      }
    },
    [compareMode, compareAssetB, selectAssetForCompare, handleChangeAsset]
  );

  const handlePrevAsset = useCallback(() => {
    if (currentIndex === null) {
      return;
    }
    handleChangeAsset(Math.max(0, currentIndex - 1));
  }, [currentIndex, handleChangeAsset]);

  const handleNextAsset = useCallback(() => {
    if (currentIndex === null) {
      return;
    }
    handleChangeAsset(Math.min(assetsToUse.length - 1, currentIndex + 1));
  }, [currentIndex, assetsToUse.length, handleChangeAsset]);

  // On a touch screen the asset follows a sideways drag and turns to the
  // neighbour on release, with the physics of an iOS gallery.
  const swipe = useSwipePager({
    pageKey: currentAsset?.id,
    hasPrev: currentIndex !== null && currentIndex > 0,
    hasNext: currentIndex !== null && currentIndex < assetsToUse.length - 1,
    onPrev: handlePrevAsset,
    onNext: handleNextAsset,
    excluded: SWIPE_EXCLUDED,
    enabled: !compareMode
  });

  const strip = useMemo(
    () =>
      currentIndex === null || compareAssetB
        ? null
        : filmstripWindow(
            assetsToUse,
            currentIndex,
            FILMSTRIP_NEIGHBOURS,
            compareMode
          ),
    [assetsToUse, currentIndex, compareAssetB, compareMode]
  );
  const navigation = strip ? (
    <AssetFilmstrip
      current={currentAsset}
      strip={strip}
      compareMode={compareMode}
      compareSelectedId={compareAssetA?.id}
      onPrev={handlePrevAsset}
      onNext={handleNextAsset}
      onThumbnail={handleThumbnailClick}
    />
  ) : null;

  // The viewer's own actions on the asset on screen. They are buttons on
  // their own, and one menu after a caller's actions.
  const viewerActions: ViewerAction[] = [
    {
      key: "download",
      label: t("assetViewer.download"),
      icon: <DownloadIcon />,
      menuIcon: <DownloadIcon fontSize="small" />,
      onClick: handleDownload
    }
  ];
  if (editAction && !compareMode && inLibrary) {
    viewerActions.push({
      key: "edit",
      label: editAction.tooltip,
      icon: <EditIcon />,
      menuIcon: <EditIcon fontSize="small" />,
      onClick: handleEdit
    });
  }
  if (transformSource && !compareMode && inLibrary) {
    viewerActions.push({
      key: "transform",
      label: tShared("transformWithWorkflow.open"),
      icon: <AutoFixHighOutlinedIcon />,
      menuIcon: <AutoFixHighOutlinedIcon fontSize="small" />,
      onClick: handleTransform
    });
  }
  if (currentAsset?.workflow_id && !compareMode && inLibrary) {
    viewerActions.push({
      key: "open-workflow",
      label: t("assetViewer.openWorkflow"),
      icon: <AccountTreeIcon />,
      menuIcon: <AccountTreeIcon fontSize="small" />,
      onClick: handleOpenWorkflow
    });
  }
  if (
    isElectron &&
    currentAsset?.content_type &&
    isClipboardSupported(currentAsset.content_type)
  ) {
    viewerActions.push({
      key: "copy",
      label: copyTooltip(currentAsset.content_type, copied),
      icon: copied ? <CheckIcon /> : <ContentCopyIcon />,
      menuIcon: <ContentCopyIcon fontSize="small" />,
      onClick: () => void handleCopyToClipboard()
    });
  }
  if (canCompare && !compareMode && !compareAssetB) {
    viewerActions.push({
      key: "compare",
      label: t("assetViewer.compareImage"),
      icon: <CompareIcon />,
      menuIcon: <CompareIcon fontSize="small" />,
      onClick: startCompareMode
    });
  }
  if (currentAsset && !compareMode && inLibrary) {
    viewerActions.push({
      key: "info",
      label: showInfo ? t("assetViewer.hideInfo") : t("assetViewer.showInfo"),
      icon: <InfoOutlinedIcon />,
      menuIcon: <InfoOutlinedIcon fontSize="small" />,
      onClick: toggleInfo
    });
  }

  if (!open) {
    return null;
  }

  return (
    <div ref={containerRef} className="nt-web-asset-viewer-cefb2c-container-styles">
      <Dialog
        className="asset-viewer-dialog"
        maxWidth={false}
        fullWidth
        open={open}
        onClose={handleClose}
        aria-label={t("assetViewer.label")}
        variant="fullscreen"
      >
        {/* Compare mode instruction bar */}
        {compareMode && !compareAssetB && (
          <FlexRow className="compare-mode-bar" gap={SPACING.xs} align="center">
            <Text size="small">
              {t("assetViewer.selectImageToCompare")}
            </Text>
            <EditorButton density="compact" onClick={cancelCompareMode}>
              {t("assetViewer.cancel")}
            </EditorButton>
          </FlexRow>
        )}

        {/* Show ImageComparer when both assets selected, otherwise show normal viewer */}
        {compareAssetA && compareAssetB ? (
          <div style={{ width: "100%", height: "calc(100% - 120px)" }}>
            <ImageComparer
              imageA={compareAssetA.get_url || ""}
              imageB={compareAssetB.get_url || ""}
              labelA={compareAssetA.name || "A"}
              labelB={compareAssetB.name || "B"}
              showLabels={true}
              showMetadata={true}
              initialMode="horizontal"
            />
          </div>
        ) : (
          // display: contents keeps the viewer's own sizing; touch events
          // still bubble through this wrapper.
          <div
            ref={swipe.wrapperRef}
            className="asset-swipe-area"
            style={{ display: "contents" }}
            onTouchStart={swipe.onTouchStart}
            onTouchMove={swipe.onTouchMove}
            onTouchEnd={swipe.onTouchEnd}
          >
            {assetViewer}
          </div>
        )}
        {navigation}

        {caption && !compareMode && (
          <div
            className="caption-overlay"
            // The filmstrip owns the bottom 120px whenever it is on screen.
            style={{ bottom: navigation ? 120 : 0 }}
          >
            <Text size="small" className="caption-text">
              {caption}
            </Text>
          </div>
        )}

        {showInfo && currentAsset && !compareMode && (
          <div className="info-panel-overlay">
            <AssetInfoPanel asset={currentAsset} onOpenWorkflow={handleClose} />
          </div>
        )}

        {/*
          Render the toolbar after the main viewer in DOM order so it paints (and
          receives hit targets) on top; ImageViewer is a full-area interactive layer
          and would otherwise take precedence for equal/ambiguous stacking.
        */}
        <FloatingToolbar
          className="actions nt-web-asset-viewer-cefb2c-sx-1"
          aria-label={t("assetViewer.label")}
         
        >
          {currentAsset && !compareMode && (
            <OverlayLayerProvider value={FLOATING_Z_INDEX}>
              <AssetFileStatus asset={currentAsset} onRemoved={handleClose} />
            </OverlayLayerProvider>
          )}
          {callerActions != null && callerActions !== false && (
            // Menus and dialogs these actions open have to stack above the
            // fullscreen viewer, not under it at the modal layer.
            <OverlayLayerProvider value={FLOATING_Z_INDEX}>
              {callerActions}
              <ToolbarDivider />
            </OverlayLayerProvider>
          )}
          {callerActions != null && callerActions !== false ? (
            // The caller's actions lead, so the viewer's own fold into one
            // menu rather than doubling the row.
            <>
              <ToolbarIconButton
                ref={setMoreButton}
                icon={<MoreVertIcon />}
                tooltip={t("assetViewer.moreActions")}
                ariaLabel={t("assetViewer.moreActions")}
                aria-haspopup="menu"
                aria-expanded={moreOpen}
                onClick={openMore}
                className="button more"
                nodrag={false}
              />
              <EditorMenu
                anchorEl={moreButton}
                open={moreOpen}
                onClose={closeMore}
                anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
                transformOrigin={{ vertical: "top", horizontal: "right" }}
                slotProps={{
                  list: { "aria-label": t("assetViewer.moreActions") }
                }}
              >
                {viewerActions.map((action) => (
                  <MenuItemPrimitive
                    key={action.key}
                    label={action.label}
                    icon={action.menuIcon}
                    onClick={() => {
                      closeMore();
                      action.onClick();
                    }}
                  />
                ))}
              </EditorMenu>
            </>
          ) : (
            viewerActions.map((action) =>
              action.key === "download" ? (
                <DownloadButton
                  key={action.key}
                  onClick={action.onClick}
                  className="button download"
                  nodrag={false}
                />
              ) : (
                <ToolbarIconButton
                  key={action.key}
                  icon={action.icon}
                  tooltip={action.label}
                  onClick={action.onClick}
                  className={`button ${action.key}`}
                  nodrag={false}
                />
              )
            )
          )}
          <CloseButton
            onClick={compareAssetB ? exitCompareView : handleClose}
            tooltip={t("assetViewer.close")}
            className="button close"
            nodrag={false}
          />
        </FloatingToolbar>
      </Dialog>
      {transformAsset && (
        <TransformWithWorkflowView
          key={transformAsset.id}
          source={transformSourceFromAsset(transformAsset)}
          onClose={() => setTransformAsset(null)}
          aboveFloating
        />
      )}
    </div>
  );
};

export default memo(AssetViewer);
