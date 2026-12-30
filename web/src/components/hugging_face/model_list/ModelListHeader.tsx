import React, { useCallback } from "react";
import { useTranslation } from "react-i18next";
import {
  Text,
  FlexRow,
  ToolbarIconButton,
  SelectField,
  Box,
  SPACING
} from "../../ui_primitives";
import { ArrowUpwardIcon, ArrowDownwardIcon } from "@nodetool-ai/ui/icons";
import SearchInput from "../../search/SearchInput";
import { useModelManagerStore } from "../../../stores/ModelManagerStore";
import type {
  ModelSortField,
  ModelScope,
  ModelSource
} from "../../../stores/ModelManagerStore";
import { useShallow } from "zustand/react/shallow";
import { ScopeToggle } from "./ScopeToggle";
import { SourceToggle } from "./SourceToggle";
import { HUB_RESULT_LIMIT } from "./useModels";
import { useModelDownloadTarget } from "../../../hooks/useModelDownloadTarget";
import { Caption, Tooltip } from "../../ui_primitives";
import "./ModelListHeader.css";

interface ModelListHeaderProps {
  totalCount: number;
  filteredCount: number;
  scope: ModelScope;
  onScopeChange: (scope: ModelScope) => void;
  source: ModelSource;
  onSourceChange: (source: ModelSource) => void;
  /** Attached worker display name, or null when no worker is attached. */
  workerName: string | null;
  /** Whether the attached worker supports model management. */
  workerSupported: boolean;
}

const SORT_OPTION_KEYS: { value: ModelSortField; key: string }[] = [
  { value: "fit", key: "sortOptions.fit" },
  { value: "name", key: "sortOptions.name" },
  { value: "size", key: "sortOptions.size" },
  { value: "downloads", key: "sortOptions.downloads" },
  { value: "likes", key: "sortOptions.likes" }
];

const ModelListHeader: React.FC<ModelListHeaderProps> = ({
  totalCount,
  filteredCount,
  scope,
  onScopeChange,
  source,
  onSourceChange,
  workerName,
  workerSupported
}) => {
  const { t } = useTranslation();
  const sortOptions = SORT_OPTION_KEYS.map(({ value, key }) => ({
    value,
    label: t(`i18n-next29.${key}`)
  }));
  const resultLabel = source === "hub"
    ? filteredCount >= HUB_RESULT_LIMIT
      ? t("i18n-next29.results.top", { count: HUB_RESULT_LIMIT })
      : t("i18n-next29.results.result", { count: filteredCount })
    : filteredCount !== totalCount
      ? t("i18n-next29.results.filtered", { filteredCount, totalCount })
      : t("i18n-next29.results.model", { count: totalCount });
  const {
    modelSearchTerm,
    setModelSearchTerm,
    sortField,
    setSortField,
    sortDirection,
    toggleSortDirection
  } = useModelManagerStore(
    useShallow((state) => ({
      modelSearchTerm: state.modelSearchTerm,
      setModelSearchTerm: state.setModelSearchTerm,
      sortField: state.sortField,
      setSortField: state.setSortField,
      sortDirection: state.sortDirection,
      toggleSortDirection: state.toggleSortDirection
    }))
  );
  const isOnboarding = source === "onboarding";
  // The Local/Worker toggle changes what you browse; downloads always land on
  // the attached worker while one is connected. State that explicitly so the
  // view toggle never reads as a download destination.
  const { scope: downloadScope, label: downloadTargetLabel } =
    useModelDownloadTarget();

  const handleSortFieldChange = useCallback(
    (value: string) => {
      setSortField(value as ModelSortField);
    },
    [setSortField]
  );

  if (isOnboarding) {
    return (
      <FlexRow align="center" justify="flex-end" className="nt-web-model-list-header-e9537c-sx-1">
        <SourceToggle source={source} onChange={onSourceChange} />
      </FlexRow>
    );
  }

  return (
    <>
      <SearchInput
        focusOnTyping={true}
        focusSearchInput={false}
        placeholder={t("i18n-next29.search.placeholder")}
        width={250}
        maxWidth={"300px"}
        onSearchChange={setModelSearchTerm}
        searchTerm={modelSearchTerm}
      />

      <Text
        size="small"
        color="secondary"
        className="nt-web-model-list-header-e9537c-sx-2"
      >
        {resultLabel}
      </Text>

      <FlexRow align="center" gap={SPACING.md} className="nt-web-model-list-header-e9537c-sx-3">
        <SourceToggle source={source} onChange={onSourceChange} />

        <ScopeToggle
          scope={scope}
          onChange={onScopeChange}
          workerName={workerName}
          supported={workerSupported}
        />

        {downloadScope === "worker" && (
          <Tooltip
            title={t("i18n-next29.downloadTarget.tooltip", { target: downloadTargetLabel })}
          >
            <Caption
              className="nt-web-model-list-header-e9537c-sx-4"
            >
              {t("i18n-next29.downloadTarget.label", { target: downloadTargetLabel })}
            </Caption>
          </Tooltip>
        )}

        <FlexRow align="center" gap={SPACING.xs}>
          <Text size="small" color="secondary" className="nt-web-model-list-header-e9537c-sx-5">
            {t("i18n-next29.sort.label")}
          </Text>
          <Box className="nt-model-list-header-sort-select">
            <SelectField
              label={t("i18n-next29.sort.ariaLabel")}
              hideLabel
              variant="outlined"
              value={sortField}
              onChange={handleSortFieldChange}
              options={sortOptions}
            />
          </Box>
          <ToolbarIconButton
            icon={
              sortDirection === "asc" ? (
                <ArrowUpwardIcon fontSize="small" />
              ) : (
                <ArrowDownwardIcon fontSize="small" />
              )
            }
            tooltip={t("i18n-next29.sort.tooltip", { direction: t(`i18n-next29.sort.${sortDirection}`) })}
            onClick={toggleSortDirection}
            size="small"
            aria-label={t("i18n-next29.sort.toggleDirection")}
            className="nt-model-list-header-sort-dir"
          />
        </FlexRow>
      </FlexRow>
    </>
  );
};

export default React.memo(ModelListHeader);
