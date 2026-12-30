import { memo, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { ArrowForwardIcon } from "@nodetool-ai/ui/icons";

import { Tooltip, ToolbarIconButton } from "../ui_primitives";
import type { ExposedInputPlacement } from "../../utils/exposedInputs";
import "./PropertyVisibilityToggle.css";

export type ExposedInputPlacementState = ExposedInputPlacement | null;

interface PropertyVisibilityToggleProps {
  /** Current exposure: null = off, handle = top, labeled = bottom. */
  placement: ExposedInputPlacementState;
  /** True when an edge is currently connected to this property's handle. */
  connected?: boolean;
  /** Cycles off → top → bottom → off. */
  onToggle: () => void;
}

const PropertyVisibilityToggle = memo<PropertyVisibilityToggleProps>(
  ({ placement, connected = false, onToggle }) => {
    const { t } = useTranslation();
    const handleClick = useCallback(() => onToggle(), [onToggle]);

    const title = useMemo(() => {
      if (placement === "handle") {
        return connected
          ? t("i18n-next63.properties.visibility.inputOnTopConnected")
          : t("i18n-next63.properties.visibility.inputOnTop");
      }
      if (placement === "labeled") {
        return connected
          ? t("i18n-next63.properties.visibility.inputOnBottomConnected")
          : t("i18n-next63.properties.visibility.inputOnBottom");
      }
      return t("i18n-next63.properties.visibility.showInputOnTop");
    }, [connected, placement, t]);

    const className = useMemo(() => {
      const parts = ["property-visibility-toggle"];
      if (placement === "handle") {
        parts.push("placement-handle");
      } else if (placement === "labeled") {
        parts.push("placement-labeled");
      }
      return parts.join(" ");
    }, [placement]);

    return (
      <Tooltip title={title} placement="top">
        <ToolbarIconButton
          tabIndex={-1}
          ariaLabel={title}
          className={className}
          data-placement={placement ?? "none"}
          onClick={handleClick}
          icon={<ArrowForwardIcon />}
        />
      </Tooltip>
    );
  }
);

PropertyVisibilityToggle.displayName = "PropertyVisibilityToggle";

export default PropertyVisibilityToggle;
