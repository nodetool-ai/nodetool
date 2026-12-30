import { InfoOutlinedIcon as InfoIcon } from "@nodetool-ai/ui/icons";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  FlexRow,
  FlexColumn,
  Text,
  Caption,
  Box,
  Popover,
  SPACING,
  getSpacingPx,
  activateOnKey
} from "../ui_primitives";
import "./CollectionHeader.css";

const CollectionHeader = () => {
  const { t } = useTranslation();
  const [formatInfoAnchor, setFormatInfoAnchor] = useState<HTMLElement | null>(
    null
  );

  return (
    <Box className="nt-web-collection-header-ad4711-sx-1">
      <FlexRow
        align="center"
        gap={1}
        className="nt-web-collection-header-ad4711-sx-2"
        onClick={(e) => setFormatInfoAnchor(e.currentTarget)}
        onKeyDown={activateOnKey<HTMLDivElement>((e) =>
          setFormatInfoAnchor(e.currentTarget)
        )}
        role="button"
        tabIndex={0}
        aria-haspopup="dialog"
        aria-expanded={Boolean(formatInfoAnchor)}
      >
        <InfoIcon size="sm" />
        <Text size="small" weight={600}>
          {t("i18n-next30.collections.headerTitle")}
        </Text>
      </FlexRow>
      <Popover
        open={Boolean(formatInfoAnchor)}
        anchorEl={formatInfoAnchor}
        onClose={() => setFormatInfoAnchor(null)}
        placement="bottom-left"
      >
        <FlexColumn gap={1} className="nt-web-collection-header-ad4711-sx-3">
          <Caption color="secondary">
            {t("i18n-next30.collections.headerDescription")}
          </Caption>
          <ul
            style={{
              marginTop: getSpacingPx(SPACING.xs),
              paddingLeft: getSpacingPx(SPACING.xl),
              listStyle: "disc"
            }}
          >
            <li>{t("i18n-next30.collections.fileTypesText")}</li>
            <li>{t("i18n-next30.collections.fileTypesStructured")}</li>
          </ul>
          <Caption color="secondary">
            {t("i18n-next30.collections.fileTypesUnsupported")}
          </Caption>
        </FlexColumn>
      </Popover>
    </Box>
  );
};

export default CollectionHeader;
