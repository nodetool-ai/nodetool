import { memo } from "react";

import { Box, FlexRow, Text } from "../ui_primitives";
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
  return (
    <FlexRow
      align="center"
      justify="center"
      className="nt-web-provider-icon-frame-9a0884-sx-1"
    >
      {icon ? (
        <Box
          component="img"
          src={icon}
          alt=""
          aria-hidden
          className={
            mono
              ? "nt-provider-icon-img nt-provider-icon-img--mono"
              : "nt-provider-icon-img"
          }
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
