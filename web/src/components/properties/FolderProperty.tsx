/** @jsxImportSource @emotion/react */
import { useTheme } from "@mui/material/styles";

import {
  TextInput,
  Popover,
  DialogTitle,
  DialogContent,
  LoadingSpinner,
  ToolbarIconButton,
  ICON_SIZE
} from "../ui_primitives";
import ErrorBanner from "../support/ErrorBanner";
import CreateNewFolderIcon from "@mui/icons-material/CreateNewFolder";
import { AssetList } from "../../stores/ApiTypes";
import { useAssetStore } from "../../stores/AssetStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import PropertyLabel from "../node/PropertyLabel";
import { useQuery } from "@tanstack/react-query";
import { PropertyProps } from "../node/PropertyInput";
import { memo, useState, useRef, useEffect, useMemo, useCallback } from "react";
import { useTranslation } from "react-i18next";
import dialogStyles from "../../styles/DialogStyles";
import isEqual from "../../utils/isEqual";
import Select from "../inputs/Select";
import { FlexRow, DialogActionButtons } from "../ui_primitives";
import {
  LOOSE_PROJECT_ID,
  useWorkspaceTabsStore
} from "../../stores/WorkspaceTabsStore";

interface FolderValue {
  type: "folder";
  asset_id: string;
}

const FolderProperty = (props: PropertyProps<FolderValue | null>) => {
  const { t } = useTranslation("translation", { keyPrefix: "i18n-next40" });
  const id = `folder-${props.property.name}-${props.propertyIndex}`;
  const load = useAssetStore((state) => state.load);
  const createFolder = useAssetStore((state) => state.createFolder);
  const projectId =
    useWorkspaceTabsStore((state) => state.activeProjectId) ?? LOOSE_PROJECT_ID;
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );
  const fetchFolders = async () => {
    return await load({ content_type: "folder", project_id: projectId });
  };
  const { data, error, isLoading, refetch } = useQuery<AssetList, Error>({
    queryKey: ["assets", { content_type: "folder", project_id: projectId }],
    queryFn: fetchFolders,
    staleTime: 30_000
  });

  // Validate that the selected value exists in the options
  const availableFolderIds = useMemo(
    () => data?.assets.map((folder) => folder.id) || [],
    [data?.assets]
  );

  const selectValue = useMemo(() => {
    const assetId = props.value?.asset_id || "";
    // Only use the asset_id if it exists in the available options
    return availableFolderIds.includes(assetId) ? assetId : "";
  }, [props.value?.asset_id, availableFolderIds]);

  const [anchorEl, setAnchorEl] = useState<HTMLButtonElement | null>(null);
  const [folderName, setFolderName] = useState<string>(t("folder.newFolder"));
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (anchorEl) {
      const timer = setTimeout(() => {
        inputRef.current?.focus();
      }, 10);
      return () => clearTimeout(timer);
    }
  }, [anchorEl]);

  const handleCreateFolder = useCallback(() => {
    setAnchorEl(null);
    createFolder(selectValue || "", folderName)
      .then(() => {
        addNotification({
          type: "success",
          content: t("folder.created", { name: folderName })
        });
        refetch();
      })
      .catch((err: unknown) => {
        addNotification({
          type: "error",
          content: err instanceof Error ? err.message : String(err)
        });
      });
  }, [createFolder, selectValue, folderName, addNotification, refetch, t]);

  const handleOpenMenu = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      setFolderName(t("folder.newFolder"));
      setAnchorEl(event.currentTarget);
    },
    [t]
  );

  const handleCloseMenu = useCallback(() => {
    setAnchorEl(null);
  }, []);

  const handleFolderNameChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setFolderName(e.target.value);
    },
    []
  );

  const handleFolderKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter") {
        handleCreateFolder();
      }
    },
    [handleCreateFolder]
  );

  const handleFolderSelect = useCallback(
    (value: string) => {
      props.onChange({
        type: "folder",
        asset_id: value
      });
    },
    [props]
  );

  const folderOptions = useMemo(
    () =>
      data?.assets.map((folder) => ({
        value: folder.id,
        label: folder.name
      })) || [],
    [data?.assets]
  );

  const theme = useTheme();
  return (
    <>
      <PropertyLabel
        name={props.property.name}
        description={props.property.description}
        id={id}
      />
      {isLoading && <LoadingSpinner size="small" />}
      {error && (
        <ErrorBanner
          onRetry={() => void refetch()}
          report={{
            source: "operation-failure",
            summary: "Failed to load folders",
            errorText: error.message
          }}
        >
          {t("property.error", { error: error.message })}
        </ErrorBanner>
      )}
      <FlexRow align="center" gap={0.5}>
        <Select
          options={folderOptions}
          value={selectValue}
          onChange={handleFolderSelect}
          placeholder={t("folder.select")}
        />
        <ToolbarIconButton
          ariaLabel={t("folder.create")}
          tooltip={t("folder.create")}
          onClick={handleOpenMenu}
          icon={<CreateNewFolderIcon sx={{ fontSize: ICON_SIZE.md }} />}
        />
      </FlexRow>
      <Popover
        css={dialogStyles(theme)}
        className="dialog"
        open={Boolean(anchorEl)}
        anchorEl={anchorEl}
        onClose={handleCloseMenu}
        aria-labelledby="alert-dialog-title"
        aria-describedby="alert-dialog-description"
      >
        <DialogTitle className="dialog-title" id="alert-dialog-title">
          {t("folder.create")}
        </DialogTitle>
        <DialogContent className="dialog-content">
          <TextInput
            className="input-field"
            inputRef={inputRef}
            value={folderName}
            placeholder={t("folder.namePlaceholder")}
            autoFocus
            spellCheck={false}
            autoComplete="off"
            onKeyDown={handleFolderKeyDown}
            onChange={handleFolderNameChange}
          />
        </DialogContent>
        <DialogActionButtons
          onCancel={handleCloseMenu}
          onConfirm={handleCreateFolder}
          confirmText={t("folder.create")}
        />
      </Popover>
    </>
  );
};

export default memo(FolderProperty, isEqual);
