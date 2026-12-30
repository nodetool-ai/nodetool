/** @jsxImportSource @emotion/react */

import { css } from "@emotion/react";

import { useTheme } from "@mui/material/styles";

import type { Theme } from "@mui/material/styles";

import { memo, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";

import { ArrowForwardIcon } from "@nodetool-ai/ui/icons";



import { Tooltip, ToolbarIconButton, MOTION } from "../ui_primitives";


import type { ExposedInputPlacement } from "../../utils/exposedInputs";



/** ArrowForward (→): top-right ↗ and bottom-right ↘ */
const HANDLE_ROTATION_DEG = -45;
const LABELED_ROTATION_DEG = 45;



const styles = (

  theme: Theme,

  placement: ExposedInputPlacement | null

) =>

  css({

    "&.property-visibility-toggle": {

      color:

        placement === null

          ? theme.vars.palette.text.primary

          : theme.vars.palette.primary.main,

      "&:hover": {

        color: theme.vars.palette.primary.main

      },

      "& svg": {

        fontSize: "var(--fontSizeNormal)",
        "--nt-icon-size": "var(--fontSizeNormal)",

        transform:

          placement === "handle"

            ? `rotate(${HANDLE_ROTATION_DEG}deg)`

            : placement === "labeled"

              ? `rotate(${LABELED_ROTATION_DEG}deg)`

              : "none",

        transition: MOTION.transform

      }

    }

  });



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

    const theme = useTheme();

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

          css={styles(theme, placement)}

          sx={

            placement === null

              ? { color: theme.vars.palette.text.primary }

              : undefined

          }

          onClick={handleClick}

          icon={<ArrowForwardIcon />}

        />

      </Tooltip>

    );

  }

);



PropertyVisibilityToggle.displayName = "PropertyVisibilityToggle";



export default PropertyVisibilityToggle;


