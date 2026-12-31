import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { Caption, FlexColumn } from "../ui_primitives";
import { looksLikeSvg, sanitizeSvgMarkup } from "../../utils/sanitizeSvg";
import "./SvgPreview.css";

interface SvgPreviewProps {
  /** SVG markup to paint. */
  markup: string;
}

/**
 * Paints SVG markup inline, sanitized.
 *
 * Inline rather than an `<img>` because the edit surface previews markup that
 * has not been saved yet — there is no stored file to point at. Everything
 * passes through `sanitizeSvgMarkup` first: the markup is written by an agent
 * or pasted by a user, and inlining it puts it on the app's own origin, where
 * the sandbox CSP the storage route sets does not apply.
 */
const SvgPreview = ({ markup }: SvgPreviewProps) => {
  const { t } = useTranslation();
  const html = useMemo(
    () => (looksLikeSvg(markup) ? sanitizeSvgMarkup(markup) : null),
    [markup]
  );

  if (html === null) {
    return (
      <FlexColumn fullWidth fullHeight align="center" justify="center">
        <Caption>{t("batch2_0.noSvgElement")}</Caption>
      </FlexColumn>
    );
  }

  return (
    <div className="nt-web-svg-preview">
      <div className="svg-host" dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
};

export default SvgPreview;
