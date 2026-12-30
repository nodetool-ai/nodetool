/**
 * Picker behind "Add model" on a 3D clip: a library model, or a .glb/.gltf
 * uploaded here, is copied into the set the clip films. The model stands on
 * the ground where the camera looks.
 */

import React, { memo, useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { UploadFileOutlinedIcon } from "@nodetool-ai/ui/icons";
import type { Vec3 } from "@nodetool-ai/model3d";
import { useAssetStore } from "../../../../stores/AssetStore";
import { useNotificationStore } from "../../../../stores/NotificationStore";
import { useAddModelToSet } from "../../hooks/useAddModelToSet";
import {
  useProjectAssetPick,
  type AssetPickSource
} from "../../../../hooks/assets/useProjectAssetPick";
import { MentionAssetTile } from "../../../../components/node_types/editing/promptComposer/MentionAssetTile";
import { useAssetMentionSearch } from "../../../../components/node_types/editing/promptComposer/useAssetMentionSearch";
import { AssetPickSourceTabs } from "../../../../components/assets/AssetPickSourceTabs";
import ErrorBanner from "../../../../components/support/ErrorBanner";
import {
  Button,
  Caption,
  Dialog,
  EmptyState,
  FlexColumn,
  FlexRow,
  LoadingSpinner,
  ScrollArea,
  SearchInput,
  SPACING
} from "../../../../components/ui_primitives";
import "./AddModelToSetDialog.css";

/** Fixed so the dialog does not resize while results load. */
const PANEL_HEIGHT = 320;

interface AddModelToSetDialogProps {
  setAssetId: string;
  /** Where the model's bottom center stands. */
  position: Vec3;
  onClose: () => void;
}

export const AddModelToSetDialog: React.FC<AddModelToSetDialogProps> = memo(
  ({ setAssetId, position, onClose }) => {
    const { t } = useTranslation();
    const addModelToSet = useAddModelToSet();
    const createAsset = useAssetStore((s) => s.createAsset);
    const pick = useProjectAssetPick();
    const [source, setSource] = useState<AssetPickSource>("project");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const fileInput = useRef<HTMLInputElement>(null);
    const fromPersonal = source === "personal" && pick.personalProjectId !== null;

    const [query, setQuery] = useState("");
    const { displayedAssets, hasMoreSaved, loadMoreSaved, handleRename } =
      useAssetMentionSearch(
        query,
        "saved",
        "model/",
        true,
        fromPersonal && pick.personalProjectId
          ? pick.personalProjectId
          : pick.projectId
      );
    // The set is a model too, and adding it to itself is never what was meant.
    const models = displayedAssets.filter((asset) => asset.id !== setAssetId);

    const handleScroll = useCallback(
      (e: React.UIEvent<HTMLDivElement>) => {
        const el = e.currentTarget;
        if (hasMoreSaved && el.scrollHeight - el.scrollTop - el.clientHeight < 120) {
          loadMoreSaved();
        }
      },
      [hasMoreSaved, loadMoreSaved]
    );

    const add = useCallback(
      async (model: { id: string; name: string }) => {
        setError(null);
        setBusy(true);
        try {
          await addModelToSet({ setAssetId, model, position });
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
          setBusy(false);
          return;
        }
        useNotificationStore.getState().addNotification({
          type: "success",
          content: t("pass3_25.timeline.inspector.model3d.modelAdded", {
            name: model.name
          })
        });
        onClose();
      },
      [addModelToSet, onClose, position, setAssetId, t]
    );

    const handleFile = useCallback(
      async (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (!file) {
          return;
        }
        setError(null);
        setBusy(true);
        let uploaded: { id: string; name: string };
        try {
          uploaded = await createAsset(
            file,
            undefined,
            undefined,
            undefined,
            "file",
            pick.projectId
          );
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
          setBusy(false);
          return;
        }
        await add({ id: uploaded.id, name: file.name });
      },
      [add, createAsset, pick.projectId]
    );

    return (
      <Dialog
        open
        onClose={busy ? undefined : onClose}
        title={t("pass3_25.timeline.inspector.model3d.addModelTitle")}
        maxWidth="sm"
        fullWidth
      >
        <FlexColumn gap={SPACING.md}>
          <Caption color="secondary">
            {t("pass3_25.timeline.inspector.model3d.addModelDescription")}
          </Caption>
          {error !== null && (
            <ErrorBanner
              report={{
                source: "operation-failure",
                summary: "Could not add a 3D model to a timeline set",
                errorText: error
              }}
              onDismiss={() => setError(null)}
            >
              {t("pass3_25.timeline.inspector.model3d.addModelFailed", {
                reason: error
              })}
            </ErrorBanner>
          )}
          <FlexRow gap={SPACING.sm} align="center">
            {pick.personalProjectId !== null && (
              <AssetPickSourceTabs value={source} onChange={setSource} />
            )}
            <FlexRow className="nt-web-add-model-to-set-dialog-12d55b-sx-1" />
            <input
              ref={fileInput}
              type="file"
              accept=".glb,.gltf,model/gltf-binary,model/gltf+json"
              hidden
              onChange={(event) => void handleFile(event)}
              data-testid="add-model-upload-input"
            />
            <Button
              size="small"
              variant="outlined"
              startIcon={<UploadFileOutlinedIcon />}
              disabled={busy}
              onClick={() => fileInput.current?.click()}
            >
              {t("pass3_25.timeline.inspector.model3d.uploadModel")}
            </Button>
          </FlexRow>
          <SearchInput
            value={query}
            onChange={setQuery}
            placeholder={t("pass3_25.timeline.inspector.model3d.addModelSearch")}
            ariaLabel={t("pass3_25.timeline.inspector.model3d.addModelSearch")}
            size="small"
            autoFocus
            fullWidth
          />
          {busy ? (
            <FlexRow align="center" justify="center" sx={{ height: PANEL_HEIGHT }}>
              <LoadingSpinner text={t("pass3_25.timeline.inspector.model3d.addingModel")} />
            </FlexRow>
          ) : models.length === 0 ? (
            <EmptyState
              variant={query ? "no-results" : "empty"}
              title={
                query
                  ? t("pass3_25.timeline.inspector.model3d.addModelNoMatch")
                  : t("pass3_25.timeline.inspector.model3d.addModelNone")
              }
              description={t("pass3_25.timeline.inspector.model3d.addModelUploadHint")}
              size="small"
            />
          ) : (
            <ScrollArea sx={{ height: PANEL_HEIGHT }} onScroll={handleScroll}>
              <FlexRow
                wrap
                gap={SPACING.xs}
                role="listbox"
                aria-label={t("pass3_25.timeline.inspector.model3d.addModelTitle")}
              >
                {models.map((asset) => (
                  <MentionAssetTile
                    key={asset.id}
                    asset={asset}
                    selected={false}
                    onSelect={() => void add({ id: asset.id, name: asset.name })}
                    onRename={handleRename}
                    focusable
                  />
                ))}
              </FlexRow>
            </ScrollArea>
          )}
        </FlexColumn>
      </Dialog>
    );
  }
);

AddModelToSetDialog.displayName = "AddModelToSetDialog";
