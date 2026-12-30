import { memo, useCallback, useMemo, useState, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import NumberInput from "../inputs/NumberInput";
import { PropertyProps } from "../node/PropertyInput";
import PropertyLabel from "../node/PropertyLabel";
import isEqual from "../../utils/isEqual";
import { FlexColumn, FlexRow, ToolbarIconButton, Box, ICON_SIZE } from "../ui_primitives";
import { IMAGE_SIZE_PRESETS as PRESETS } from "../../config/constants";
import { LockIcon as Lock, LockOpenIcon as LockOpen, MoreVertIcon as MoreVert, SwapHorizIcon as SwapHoriz } from "@nodetool-ai/ui/icons";
import { useOptionalNodes } from "../../contexts/NodeContext";
import { ImageSizePresetsMenu } from "./ImageSizePresetsMenu";
import { useIsConnectedSelector } from "../../hooks/nodes/useIsConnected";
import ConnectedBadge from "./ConnectedBadge";
import "./ImageSizeProperty.css";

type ImageSizeValue = {
  width: number;
  height: number;
  preset?: string;
};

const ImageSizeProperty = (props: PropertyProps<ImageSizeValue>) => {
  const { t } = useTranslation();
  const { property, nodeId, value, onChange, tabIndex } = props;

  const isConnectedSelector = useIsConnectedSelector(nodeId, property.name);
  const isConnected = useOptionalNodes(isConnectedSelector, false);

  // Ensure value is an object with defaults - memoized to prevent useCallback dependency changes
  const safeValue: ImageSizeValue = useMemo(() => {
    return (typeof value === 'object' && value !== null)
      ? value
      : { width: 1024, height: 1024 };
  }, [value]);

  const [locked, setLocked] = useState(false);
  const [aspectRatio, setAspectRatio] = useState(1);
  const [anchorEl, setAnchorEl] = useState<null | HTMLElement>(null);

  const valueRef = useRef(safeValue);
  valueRef.current = safeValue;
  const lockedRef = useRef(locked);
  lockedRef.current = locked;
  const ratioRef = useRef(aspectRatio);
  ratioRef.current = aspectRatio;

  useEffect(() => {
    // Keep ratio in sync while NOT locked
    if (!locked && safeValue.width && safeValue.height) {
        setAspectRatio(safeValue.width / safeValue.height);
    }
  }, [safeValue.width, safeValue.height, locked]);

  const toggleLock = useCallback(() => {
    // Ensure we have current ratio right when locking
    if (!locked && safeValue.width && safeValue.height) {
        setAspectRatio(safeValue.width / safeValue.height);
    }
    setLocked(!locked);
  }, [locked, safeValue.width, safeValue.height]);

  const handleWidthChange = useCallback((_: React.ChangeEvent<HTMLInputElement> | null, val: number) => {
    const current = valueRef.current;
    if (lockedRef.current) {
        const newHeight = Math.round(val / ratioRef.current);
        onChange({ ...current, width: val, height: newHeight, preset: undefined });
    } else {
        onChange({ ...current, width: val, preset: undefined });
    }
  }, [onChange]);

  const handleHeightChange = useCallback((_: React.ChangeEvent<HTMLInputElement> | null, val: number) => {
    const current = valueRef.current;
    if (lockedRef.current) {
        const newWidth = Math.round(val * ratioRef.current);
        onChange({ ...current, height: val, width: newWidth, preset: undefined });
    } else {
        onChange({ ...current, height: val, preset: undefined });
    }
  }, [onChange]);

  const handlePresetClick = useCallback((event: React.MouseEvent<HTMLElement>) => {
    setAnchorEl(event.currentTarget);
  }, []);

  const handleClose = useCallback(() => {
    setAnchorEl(null);
  }, []);

  const handlePresetSelect = useCallback((preset: typeof PRESETS[0]) => {
    onChange({ ...safeValue, width: preset.width, height: preset.height, preset: preset.label });
    if (locked) {
        setAspectRatio(preset.width / preset.height);
    }
    handleClose();
  }, [safeValue, locked, onChange, handleClose]);

  const handleSwap = useCallback(() => {
    const newWidth = safeValue.height;
    const newHeight = safeValue.width;
    onChange({ ...safeValue, width: newWidth, height: newHeight, preset: undefined });
    if (locked) {
        setAspectRatio(newWidth / newHeight);
    }
  }, [safeValue, locked, onChange]);

  const matchedPreset = useMemo(() => {
    return PRESETS.find(p => p.width === safeValue.width && p.height === safeValue.height);
  }, [safeValue.width, safeValue.height]);

  const id = `image-size-${property.name}-${nodeId}`;

  if (isConnected) {
    return (
      <div className="connected">
        <PropertyLabel
          name={property.name}
          description={property.description}
          id={id}
        />
        <ConnectedBadge />
      </div>
    );
  }

  return (
    <FlexColumn className="image-size-property-container nt-web-image-size-property-5ba97c-sx-1" fullWidth>
      <PropertyLabel
        name={property.name}
        description={property.description}
        id={id}
      />
      <FlexRow className="image-size-property nt-web-image-size-property-5ba97c-sx-2" align="center" gap={1} fullWidth>
        <Box className="width-input-container nt-web-image-size-property-5ba97c-sx-3">
          <NumberInput 
              id={`${nodeId}-${property.name}-width`}
              nodeId={nodeId}
              name="W"
              value={safeValue.width}
              onChange={handleWidthChange}
              min={1}
              inputType="int"
              size="small"
              tabIndex={tabIndex}
              hideLabel={false}
          />
        </Box>
        
        <Box className="height-input-container nt-web-image-size-property-5ba97c-sx-4">
          <NumberInput 
              id={`${nodeId}-${property.name}-height`}
              nodeId={nodeId}
              name="H"
              value={safeValue.height}
              onChange={handleHeightChange}
              min={1}
              inputType="int"
              size="small"
              tabIndex={tabIndex}
              hideLabel={false}
          />
        </Box>

        <Box className="spacer nt-web-image-size-property-5ba97c-sx-5" />
        <FlexRow className="icon-container nt-web-image-size-property-5ba97c-sx-6" align="center" gap={0}>
          <ToolbarIconButton
            tooltip={t("i18n-next119.imageSize.swapWidthAndHeight")}
            icon={<SwapHoriz size="md" />}
            className="aspect-swap-button nt-web-image-size-property-5ba97c-sx-7"
            onClick={handleSwap}
            size="small"
           
          />

          <ToolbarIconButton
            tooltip={locked ? t("i18n-next119.imageSize.unlockAspectRatio") : t("i18n-next119.imageSize.lockAspectRatio")}
            icon={locked ? <Lock size="sm" /> : <LockOpen size="sm" />}
            className="aspect-lock-button nt-web-image-size-property-5ba97c-sx-8"
            onClick={toggleLock}
            active={locked}
            size="small"
           
          />

          <ToolbarIconButton
            tooltip={t("i18n-next119.imageSize.presets")}
            icon={<MoreVert size="md" />}
            className="presets-menu-button nt-web-image-size-property-5ba97c-sx-7"
            onClick={handlePresetClick}
            size="small"
           
          />
        </FlexRow>

        <ImageSizePresetsMenu 
          anchorEl={anchorEl}
          open={Boolean(anchorEl)}
          onClose={handleClose}
          onSelect={handlePresetSelect}
          currentWidth={safeValue.width}
          currentHeight={safeValue.height}
        />
      </FlexRow>
      {matchedPreset && (
        <Box
            className="matched-preset-label nt-web-image-size-property-5ba97c-sx-9"
           
        >
          {matchedPreset.label} {matchedPreset.aspectRatio}
        </Box>
      )}
    </FlexColumn>
  );
};

export default memo(ImageSizeProperty, isEqual);
