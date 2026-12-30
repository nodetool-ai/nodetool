import { memo } from "react";
import { useTheme } from "@mui/material/styles";

import { Box, FlexRow, Text, CONTROL } from "../ui_primitives";
import "./ProviderIconFrame.css";

interface ProviderIconFrameProps {
  /** Provider name. Its initial stands in when there is no logo. */
  name: string;
  icon?: string;
  /** A single-color black glyph, inverted in the dark scheme. */
  mono?: boolean;
}

/** The framed logo that starts every row of the connect dialog. */
const ProviderIconFrame: React.FC<ProviderIconFrameProps> = ({ name, icon, mono }) => {
  const theme = useTheme();
  return (
    <FlexRow
      align="center"
      justify="center"
      sx={{ backgroundColor: theme.vars.palette.background.default }} className="nt-web-provider-icon-frame-9a0884-sx-1"
    >
      {icon ? (
        <Box
          component="img"
          src={icon}
          alt=""
          aria-hidden
          sx={{
            width: CONTROL.height.xs,
            height: CONTROL.height.xs,
            objectFit: "contain",
            ...(mono && theme.applyStyles("dark", { filter: "invert(1)" }))
          }}
        />
      ) : (
        <Text aria-hidden weight={600} color="secondary">
          {name.charAt(0).toUpperCase()}
        </Text>
      )}
    </FlexRow>
  );
};

export default memo(ProviderIconFrame);
