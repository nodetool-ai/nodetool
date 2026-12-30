import React, { memo, useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { EditorButton, FlexRow, Text, SearchInput, ListGroup, LoadingSpinner } from "../ui_primitives";
import { UnifiedModel } from "../../stores/ApiTypes";
import ModelListItem from "./model_list/ModelListItem";
import { useTheme } from "@mui/material/styles";
import { AnnouncementIcon, FolderOutlinedIcon as FolderOutlined } from "@nodetool-ai/ui/icons";
import {
  isFileExplorerAvailable,
  openHuggingfacePath,
  openOllamaPath
} from "../../utils/fileExplorer";
import { isLocalhost } from "../../lib/env";
import { useHfCacheStatusStore } from "../../stores/HfCacheStatusStore";
import { useShallow } from "zustand/react/shallow";
import {
  buildHfCacheRequest,
  canCheckHfCache,
  getHfCacheKey
} from "../../utils/hfCache";
import "./RecommendedModels.css";

interface RecommendedModelsProps {
  recommendedModels: UnifiedModel[];
  startDownload: (model: UnifiedModel) => void;
}

const RecommendedModelsInner: React.FC<RecommendedModelsProps> = ({
  recommendedModels,
  startDownload
}) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const [searchQuery, setSearchQuery] = useState("");
  const { cacheStatuses, cachePending, cacheVersion, ensureStatuses } =
    useHfCacheStatusStore(
      useShallow((state) => ({
        cacheStatuses: state.statuses,
        cachePending: state.pending,
        cacheVersion: state.version,
        ensureStatuses: state.ensureStatuses
      }))
    );

  const filteredModels = useMemo(() => {
    if (!searchQuery) {return recommendedModels;}
    const query = searchQuery.toLowerCase();
    return recommendedModels.filter((model) => {
      const matches =
        model.name.toLowerCase().includes(query) ||
        model.id.toLowerCase().includes(query) ||
        model.pipeline_tag?.toLowerCase().includes(query) ||
        model.tags?.some((tag) => tag.toLowerCase().includes(query));

      return matches;
    });
  }, [recommendedModels, searchQuery]);

  useEffect(() => {
    const requests = filteredModels
      .map((model) => buildHfCacheRequest(model))
      .filter((request): request is NonNullable<typeof request> => request !== null);

    if (requests.length === 0) {
      return;
    }

    void ensureStatuses(requests);
  }, [ensureStatuses, filteredModels, cacheVersion]);

  const displayModels = useMemo(() => {
    return filteredModels.map((model) => {
      const isDownloaded =
        model.type === "llama_model" || !!cacheStatuses[getHfCacheKey(model)];
      return {
        ...model,
        downloaded: isDownloaded
      };
    });
  }, [cacheStatuses, filteredModels]);

  const handleDownload = useCallback(
    (model: UnifiedModel) => {
      startDownload(model);
    },
    [startDownload]
  );

  const downloadHandlers = useMemo(() => {
    const map = new Map<string, () => void>();
    for (const model of displayModels) {
      map.set(model.id, () => handleDownload(model));
    }
    return map;
  }, [displayModels, handleDownload]);

  if (!recommendedModels) {
    return <LoadingSpinner size="small" />;
  }

  return (
    <>
      <FlexRow
        className="search-models-container nt-web-recommended-models-d9c1f4-sx-1"
        gap={2}
        align="center"
       
      >
        <SearchInput
          className="search-models-input"
          placeholder={t("i18n-next55.recommendedModels.searchPlaceholder")}
          size="small"
          value={searchQuery}
          onChange={setSearchQuery}
          fullWidth
        />
      </FlexRow>

      {displayModels.length === 0 ? (
        <Text
          sx={{ color: "var(--palette-grey-200)" }} className="nt-web-recommended-models-d9c1f4-sx-2"
        >
          {searchQuery
            ? t("i18n-next55.recommendedModels.noModelsFoundFor", {
                query: searchQuery
              })
            : t("i18n-next55.recommendedModels.noModelsFound")}
        </Text>
      ) : (
        <ListGroup>
          {displayModels.map((model) => {
            const cacheKey = getHfCacheKey(model);
            const isCacheable = canCheckHfCache(model);
            const isCheckingCache =
              isCacheable &&
              (cachePending[cacheKey] || cacheStatuses[cacheKey] === undefined);
            return (
              <ModelListItem
                compactView={true}
                key={model.id}
                model={model}
                onDownload={downloadHandlers.get(model.id)!}
                isCheckingCache={isCheckingCache}
              />
            );
          })}
        </ListGroup>
      )}
      <Text
        sx={{ color: theme.vars.palette.grey[100] }} className="nt-web-recommended-models-d9c1f4-sx-3"
        component="div"
      >
        <AnnouncementIcon
          fontSize="small"
          sx={{ color: theme.vars.palette.warning.main }} className="nt-web-recommended-models-d9c1f4-sx-4"
        />
        {t("i18n-next55.recommendedModels.cacheLocationInfo")}
      </Text>
      <Text
        sx={{ color: theme.vars.palette.grey[200] }} className="nt-web-recommended-models-d9c1f4-sx-5"
        component="div"
        size="small"
      >
        {t("i18n-next55.recommendedModels.accessInfo")}
      </Text>

      {isLocalhost && isFileExplorerAvailable() && (
        <FlexRow gap={2} mt={2}>
          <EditorButton
            variant="outlined"
            density="normal"
            onClick={openHuggingfacePath}
          >
            <FolderOutlined className="nt-web-recommended-models-d9c1f4-sx-6" />
            {t("i18n-next55.recommendedModels.openHuggingFaceFolder")}
          </EditorButton>
          <EditorButton
            variant="outlined"
            density="normal"
            onClick={openOllamaPath}
          >
            <FolderOutlined className="nt-web-recommended-models-d9c1f4-sx-6" />
            {t("i18n-next55.recommendedModels.openOllamaFolder")}
          </EditorButton>
        </FlexRow>
      )}
    </>
  );
};

const RecommendedModels = memo(RecommendedModelsInner);
RecommendedModels.displayName = 'RecommendedModels';

export default RecommendedModels;
