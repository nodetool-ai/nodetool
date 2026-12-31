import React, { memo, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { IconForType } from "../../config/IconForType";
import {
  Tooltip,
  Text,
  Chip,
  EditorButton,
  Box,
  Popover,
  Autocomplete
} from "../ui_primitives";
import { FilterListIcon } from "@nodetool-ai/ui/icons";
import useMetadataStore from "../../stores/MetadataStore";
import useNodeMenuStore from "../../stores/NodeMenuStore";
import { useNodeProviderFilter } from "../../hooks/useNodeProviderFilter";
import { useShallow } from "zustand/react/shallow";
import "./TypeFilterChips.css";

interface TypeFilterChipsProps {
  selectedInputType: string;
  setSelectedInputType: (value: string) => void;
  selectedOutputType: string;
  setSelectedOutputType: (value: string) => void;
}

const TYPE_CATEGORIES = [
  { value: "image", key: "image", icon: "image" },
  { value: "text", key: "text", icon: "text" },
  { value: "audio", key: "audio", icon: "audio" },
  { value: "video", key: "video", icon: "video" },
  { value: "float", key: "number", icon: "float" }
];

const TYPE_CHIP_ICON_CONTAINER_STYLE = { width: 14, height: 14 } as const;

type TypeOption = {
  value: string;
  label: string;
  key?: string;
};

const ALL_INPUT_OPTION = {
  value: "",
  key: "allInputTypes"
} as const;

const ALL_OUTPUT_OPTION = {
  value: "",
  key: "allOutputTypes"
} as const;

const AUTOCOMPLETE_SLOT_PROPS = {
  popper: {
    className: "nt-type-filter-autocomplete-popper"
  }
} as const;

const TypeFilterChips: React.FC<TypeFilterChipsProps> = memo(
  ({
    selectedInputType,
    setSelectedInputType,
    selectedOutputType,
    setSelectedOutputType
  }) => {
    const { t } = useTranslation();
    const { selectedProviderType, setSelectedProviderType } = useNodeMenuStore(
      useShallow((state) => ({
        selectedProviderType: state.selectedProviderType,
        setSelectedProviderType: state.setSelectedProviderType
      }))
    );
    const [menuAnchor, setMenuAnchor] = useState<null | HTMLElement>(null);
    const metadata = useMetadataStore((state) => state.metadata);
    const { missingKeyCount, showNodesWithoutKey } = useNodeProviderFilter();
    const totalNodeCount = useMemo(
      () =>
        Object.keys(metadata).length -
        (showNodesWithoutKey ? 0 : missingKeyCount),
      [metadata, missingKeyCount, showNodesWithoutKey]
    );

    const allTypeOptions = useMemo<TypeOption[]>(() => {
      const allTypes = new Set<string>();
      Object.values(metadata).forEach((node) => {
        node.properties.forEach((prop) => {
          if (prop.type?.type) {
            allTypes.add(prop.type.type);
          }
        });
        node.outputs.forEach((output) => {
          if (output.type?.type) {
            allTypes.add(output.type.type);
          }
        });
      });

      const sorted = Array.from(allTypes).sort((a, b) => a.localeCompare(b));
      return sorted.map((value) => ({
        value,
        label: value === "float" ? t("typeFilters.number") : value
      }));
    }, [metadata, t]);

    const inputTypeOptions = useMemo<TypeOption[]>(
      () => [{ value: "", label: t(`typeFilters.${ALL_INPUT_OPTION.key}`) }, ...allTypeOptions],
      [allTypeOptions, t]
    );
    const outputTypeOptions = useMemo<TypeOption[]>(
      () => [{ value: "", label: t(`typeFilters.${ALL_OUTPUT_OPTION.key}`) }, ...allTypeOptions],
      [allTypeOptions, t]
    );

    const selectedInputOption = useMemo<TypeOption>(
      () =>
        inputTypeOptions.find((option) => option.value === selectedInputType) ??
        { value: "", label: t(`typeFilters.${ALL_INPUT_OPTION.key}`) },
      [inputTypeOptions, selectedInputType, t]
    );

    const selectedOutputOption = useMemo<TypeOption>(
      () =>
        outputTypeOptions.find(
          (option) => option.value === selectedOutputType
        ) ?? { value: "", label: t(`typeFilters.${ALL_OUTPUT_OPTION.key}`) },
      [outputTypeOptions, selectedOutputType, t]
    );

    const filterTypeOptions = useCallback(
      (options: TypeOption[], query: string): TypeOption[] => {
        const normalizedQuery = query.trim().toLowerCase();
        if (!normalizedQuery) {
          return options;
        }
        return options.filter((option) =>
          `${option.label} ${option.value}`
            .toLowerCase()
            .includes(normalizedQuery)
        );
      },
      []
    );

    const handleOutputClick = useCallback(
      (type: string) => {
        if (selectedOutputType === type) {
          setSelectedOutputType("");
        } else {
          setSelectedOutputType(type);
        }
      },
      [selectedOutputType, setSelectedOutputType]
    );

    const handleTypeChipClick = useCallback(
      (event: React.MouseEvent<HTMLElement>) => {
        const type = event.currentTarget.dataset.type;
        if (type) {
          handleOutputClick(type);
        }
      },
      [handleOutputClick]
    );

    const handleOpenMenu = useCallback(
      (event: React.MouseEvent<HTMLElement>) => {
        setMenuAnchor(event.currentTarget);
      },
      []
    );

    const handleCloseMenu = useCallback(() => {
      setMenuAnchor(null);
    }, []);

    const handleLocalProviderClick = useCallback(() => {
      setSelectedProviderType(
        selectedProviderType === "local" ? "all" : "local"
      );
    }, [selectedProviderType, setSelectedProviderType]);

    const handleApiProviderClick = useCallback(() => {
      setSelectedProviderType(
        selectedProviderType === "api" ? "all" : "api"
      );
    }, [selectedProviderType, setSelectedProviderType]);

    const menuOpen = Boolean(menuAnchor);

    return (
      <Box className="type-filter-chips">
        <Box className="quick-filters">
          <Box className="provider-quick">
            <Chip
              className={`provider-quick-chip ${selectedProviderType === "local" ? "selected" : ""}`}
              size="small"
              label={t("typeFilters.local")}
              onClick={handleLocalProviderClick}
            />
            <Chip
              className={`provider-quick-chip ${selectedProviderType === "api" ? "selected" : ""}`}
              size="small"
              label={t("typeFilters.api")}
              onClick={handleApiProviderClick}
            />
          </Box>
          <span className="quick-label">{t("typeFilters.output")}</span>
          <Box className="type-chips filter-section">
            {TYPE_CATEGORIES.map((type) => (
              <Tooltip
                key={type.value}
                title={t("typeFilters.filterBy", { type: t(`typeFilters.${type.key}`) })}
                placement="top"
              >
                <Chip
                  className={`type-chip ${
                    selectedInputType === type.value ||
                    selectedOutputType === type.value
                      ? "selected"
                      : ""
                  }`}
                  size="small"
                  icon={
                    <IconForType
                      iconName={type.icon}
                      containerStyle={TYPE_CHIP_ICON_CONTAINER_STYLE}
                    />
                  }
                  label={t(`typeFilters.${type.key}`)}
                  data-type={type.value}
                  onClick={handleTypeChipClick}
                />
              </Tooltip>
            ))}
          </Box>
        </Box>

        <Box className="filter-actions">
          <EditorButton
            variant="outlined"
            className="more-filters-button"
            startIcon={<FilterListIcon />}
            onClick={handleOpenMenu}
          >
            {t("typeFilters.filters")}
          </EditorButton>
          <span className="node-count">
            {t("typeFilters.nodeCount", { count: totalNodeCount })}
          </span>
        </Box>

        <Popover
          anchorEl={menuAnchor}
          open={menuOpen}
          onClose={handleCloseMenu}
          placement="bottom-left"
          paperClassName="nt-type-filter-popover"
        >
          <Box
            className="filter-menu-content nt-web-type-filter-chips-c26763-sx-1"
           
          >
            <Box className="menu-header">
              <Text
                size="smaller"
                color="secondary"
                className="nt-web-type-filter-chips-c26763-sx-2"
              >
              {t("typeFilters.description")}
              </Text>
            </Box>

            <Text
              className="nt-web-type-filter-chips-c26763-sx-3"
            >
              {t("typeFilters.inputType")}
            </Text>
            <Autocomplete<TypeOption, false, false>
              className="filter-select nt-web-type-filter-chips-c26763-sx-2"
              size="small"
              label={t("typeFilters.searchInputType")}
              hideLabel
              placeholder={t("typeFilters.searchInputType")}
              options={inputTypeOptions}
              value={selectedInputOption}
              isOptionEqualToValue={(option, value) =>
                option.value === value.value
              }
              getOptionLabel={(option) => option.label}
              filterOptions={(options, state) =>
                filterTypeOptions(options, state.inputValue)
              }
              onChange={(_, option) =>
                setSelectedInputType(option?.value ?? "")
              }
              slotProps={AUTOCOMPLETE_SLOT_PROPS}
            />

            <Text
              className="nt-web-type-filter-chips-c26763-sx-3"
            >
              {t("typeFilters.outputType")}
            </Text>
            <Autocomplete<TypeOption, false, false>
              className="filter-select"
              size="small"
              label={t("typeFilters.searchOutputType")}
              hideLabel
              placeholder={t("typeFilters.searchOutputType")}
              options={outputTypeOptions}
              value={selectedOutputOption}
              isOptionEqualToValue={(option, value) =>
                option.value === value.value
              }
              getOptionLabel={(option) => option.label}
              filterOptions={(options, state) =>
                filterTypeOptions(options, state.inputValue)
              }
              onChange={(_, option) =>
                setSelectedOutputType(option?.value ?? "")
              }
              slotProps={AUTOCOMPLETE_SLOT_PROPS}
            />
          </Box>
        </Popover>
      </Box>
    );
  }
);

TypeFilterChips.displayName = "TypeFilterChips";

export default TypeFilterChips;
