import { memo } from "react";
import { useTheme } from "@mui/material/styles";

import { Box, FlexRow, Text, BORDER_RADIUS, CONTROL } from "../ui_primitives";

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
      sx={{
        width: CONTROL.height.xl,
        height: CONTROL.height.xl,
        minWidth: CONTROL.height.xl,
        borderRadius: BORDER_RADIUS.lg,
        backgroundColor: theme.vars.palette.background.default,
        overflow: "hidden"
      }}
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
