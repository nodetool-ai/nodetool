import React, { memo, useState, useMemo, useEffect, useCallback } from "react";
import { useTranslation } from "react-i18next";

import { Text, Caption, EditorButton, ToolbarIconButton, Chip, Box, FlexRow, ProgressBar, Collapse, Card, ListGroup, ListItemRow } from "../ui_primitives";
import { ExpandMoreIcon, DownloadIcon, CheckCircleIcon, InventoryIcon } from "@nodetool-ai/ui/icons";
import { ModelPack, UnifiedModel } from "../../stores/ApiTypes";
import { useModelDownloadStore } from "../../stores/ModelDownloadStore";
import { formatBytes } from "../../utils/modelFormatting";
import { useHfCacheStatusStore } from "../../stores/HfCacheStatusStore";
import { useShallow } from "zustand/react/shallow";
import {
  buildHfCacheRequest,
  canCheckHfCache,
  getHfCacheKey
} from "../../utils/hfCache";
import { Tooltip } from "../ui_primitives";
import { useModelDownloadTarget } from "../../hooks/useModelDownloadTarget";
import "./ModelPackCard.css";

interface ModelPackCardProps {
  pack: ModelPack;
  onDownloadAll: (models: UnifiedModel[]) => void;
}

const ModelPackCard: React.FC<ModelPackCardProps> = ({
  pack,
  onDownloadAll
}) => {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const packModelIds = useMemo(
    () => pack.models.map((m) => m.id),
    [pack.models]
  );
  const activeDownloadSelector = useCallback(
    (state: ReturnType<typeof useModelDownloadStore.getState>) => {
      const parts: string[] = [];
      for (const id of packModelIds) {
        const d = state.downloads[id];
        if (d && (d.status === "running" || d.status === "progress")) {
          parts.push(id);
        }
      }
      return parts.join("\0");
    },
    [packModelIds]
  );
  const activeDownloadKey = useModelDownloadStore(activeDownloadSelector);
  const activeDownloadSet = useMemo(
    () => new Set(activeDownloadKey ? activeDownloadKey.split("\0") : []),
    [activeDownloadKey]
  );
  const { cacheStatuses, cacheVersion, ensureStatuses } = useHfCacheStatusStore(
    useShallow((state) => ({
      cacheStatuses: state.statuses,
      cacheVersion: state.version,
      ensureStatuses: state.ensureStatuses
    }))
  );
  const downloadTarget = useModelDownloadTarget();

  const activeDownloads = useMemo(
    () => pack.models.filter((model) => activeDownloadSet.has(model.id)),
    [activeDownloadSet, pack.models]
  );

  useEffect(() => {
    const requests = pack.models
      .map((model) => buildHfCacheRequest(model))
      .filter((request): request is NonNullable<typeof request> => request !== null);

    if (requests.length === 0) {
      return;
    }

    void ensureStatuses(requests);
  }, [ensureStatuses, pack.models, cacheVersion]);

  const downloadedModels = useMemo(() => {
    const downloaded = new Set<string>();
    pack.models.forEach((model) => {
      if (canCheckHfCache(model)) {
        const key = getHfCacheKey(model);
        if (cacheStatuses[key]) {
          downloaded.add(model.id);
        }
      } else if (model.type === "llama_model") {
        downloaded.add(model.id);
      }
    });
    return downloaded;
  }, [cacheStatuses, pack.models]);

  const allDownloaded = downloadedModels.size === pack.models.length;
  const someDownloaded =
    downloadedModels.size > 0 && downloadedModels.size < pack.models.length;
  const isDownloading = activeDownloads.length > 0;

  const downloadProgress = useMemo(() => {
    if (!isDownloading) {return 0;}
    const total = pack.models.length;
    const completed = downloadedModels.size;
    return (completed / total) * 100;
  }, [isDownloading, pack.models.length, downloadedModels.size]);

  const handleDownloadAll = useCallback(() => {
    const modelsToDownload = pack.models.filter(
      (m) => !downloadedModels.has(m.id)
    );
    if (modelsToDownload.length > 0) {
      onDownloadAll(modelsToDownload);
    }
  }, [onDownloadAll, pack.models, downloadedModels]);

  const handleToggleExpanded = useCallback(() => {
    setExpanded((prev) => !prev);
  }, []);

  return (
    <Card
      padding="none"
      variant="outlined"
      radius="sm"
      className="nt-web-model-pack-card-ea6c68-sx-1"
    >
      <Box className="nt-web-model-pack-card-ea6c68-sx-2">
        <FlexRow align="flex-start" gap={2}>
          <InventoryIcon
            className={`nt-web-model-pack-card-ea6c68-sx-3 ${
              allDownloaded
                ? "nt-web-model-pack-card-ea6c68-sx-3--downloaded"
                : "nt-web-model-pack-card-ea6c68-sx-3--primary"
            }`}
          />
          <Box className="nt-web-model-pack-card-ea6c68-sx-4">
            <FlexRow align="center" gap={1} className="model-pack-card-title-row">
              <Text size="normal" weight={600}>
                {pack.title}
              </Text>
              {allDownloaded && (
                <CheckCircleIcon
                  className="nt-web-model-pack-card-ea6c68-sx-5"
                />
              )}
            </FlexRow>
            <Text
              size="small"
              color="secondary"
              className="nt-web-model-pack-card-ea6c68-sx-6"
            >
              {pack.description}
            </Text>
            <FlexRow gap={1} wrap>
              {pack.tags?.slice(0, 4).map((tag) => (
                <Chip
                  key={tag}
                  label={tag}
                  compact
                />
              ))}
              <Chip
                label={t("i18n-next55.modelPack.modelCount", {
                  count: pack.models.length
                })}
                compact
              />
              {pack.total_size && (
                <Chip
                  label={formatBytes(pack.total_size)}
                  compact
                />
              )}
            </FlexRow>
          </Box>
        </FlexRow>

        {isDownloading && (
          <Box className="nt-web-model-pack-card-ea6c68-sx-7">
            <ProgressBar
              value={downloadProgress}
              showValue={false}
            />
            <Caption color="secondary">
              {t("i18n-next55.modelPack.downloadingProgress", {
                active: activeDownloads.length,
                total: pack.models.length,
                count: pack.models.length
              })}
            </Caption>
          </Box>
        )}
      </Box>

      <FlexRow align="center" justify="space-between" className="nt-web-model-pack-card-ea6c68-sx-8">
        <Tooltip
          title={
            pack.total_size
              ? t("i18n-next55.modelPack.downloadToTarget", {
                  size: formatBytes(pack.total_size),
                  target: downloadTarget.label
                })
              : t("i18n-next55.modelPack.downloadsToTarget", {
                  target: downloadTarget.label
                })
          }
        >
          <EditorButton
            variant={allDownloaded ? "outlined" : "contained"}
            size="small"
            startIcon={allDownloaded ? <CheckCircleIcon /> : <DownloadIcon />}
            onClick={handleDownloadAll}
            disabled={allDownloaded}
            loading={isDownloading}
            className="nt-web-model-pack-card-ea6c68-sx-9"
          >
            {allDownloaded
              ? t("i18n-next55.modelPack.allDownloaded")
              : someDownloaded
                ? t("i18n-next55.modelPack.downloadRemaining", {
                    count: pack.models.length - downloadedModels.size
                  })
                : t("i18n-next55.modelPack.downloadAll")}
          </EditorButton>
        </Tooltip>

        <ToolbarIconButton
          icon={<ExpandMoreIcon />}
          tooltip={
            expanded
              ? t("i18n-next55.modelPack.collapseDetails")
              : t("i18n-next55.modelPack.expandDetails")
          }
          onClick={handleToggleExpanded}
          className={`nt-web-model-pack-card-ea6c68-sx-10${
            expanded ? " nt-web-model-pack-card-ea6c68-sx-10--expanded" : ""
          }`}
          size="small"
        />
      </FlexRow>

      <Collapse in={expanded}>
        <Box className="nt-web-model-pack-card-ea6c68-sx-11">
          <Text
            size="small" weight={500}
            color="secondary"
            className="nt-web-model-pack-card-ea6c68-sx-6"
          >
            {t("i18n-next55.modelPack.includedModels")}
          </Text>
          <ListGroup compact flush>
            {pack.models.map((model) => (
              <ListItemRow
                key={model.id}
                primary={model.name || model.id}
                secondary={`${model.repo_id}/${model.path}`}
                className="nt-web-model-pack-card-ea6c68-sx-12"
              >
                {downloadedModels.has(model.id) && (
                  <CheckCircleIcon
                    className="nt-web-model-pack-card-ea6c68-sx-13"
                  />
                )}
                {model.size_on_disk && (
                  <Caption
                    className="nt-web-model-pack-card-ea6c68-sx-14"
                  >
                    {formatBytes(model.size_on_disk)}
                  </Caption>
                )}
              </ListItemRow>
            ))}
          </ListGroup>
        </Box>
      </Collapse>
    </Card>
  );
};

export default memo(ModelPackCard);
