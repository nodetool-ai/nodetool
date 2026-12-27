/** A sheet of paper that stands for a file: with its text, or its type. */
import type { ReactNode } from "react";

import { FONT_WEIGHT } from "../../ui_primitives";
import type { TextPreview, TokenKind } from "./textPreview";

/** Paper is light in both themes, so its inks are fixed too. */
const ink = (percent: number, color = "var(--palette-common-black)"): string =>
  `color-mix(in srgb, ${color} ${percent}%, var(--palette-common-white))`;
const INK = ink(88);
const SOFT_INK = ink(66);
const PAPER = ink(7);
const RULE = ink(20);
const SANS = "var(--fontFamily1)";
const MONO = "var(--fontFamily2)";

const TOKEN_COLOR: Record<TokenKind, string> = {
  key: "color-mix(in srgb, var(--palette-info-main) 60%, var(--palette-common-black))",
  string:
    "color-mix(in srgb, var(--palette-success-main) 55%, var(--palette-common-black))",
  number:
    "color-mix(in srgb, var(--palette-warning-main) 60%, var(--palette-common-black))",
  comment: ink(45),
  plain: SOFT_INK
};

/** The page's left and top text edge, in the drawing's units. */
const LEFT = 14;
const TOP = 17;

const Prose = ({
  lines
}: {
  lines: Extract<TextPreview, { kind: "prose" }>["lines"];
}) => {
  let y = TOP - 5;
  return (
    <g style={{ fontFamily: SANS }}>
      {lines.map(({ text, heading }, index) => {
        y += heading ? 9.5 : 7.8;
        return (
          <text
            key={index}
            x={LEFT}
            y={y}
            fontSize={heading ? 7.6 : 5.8}
            fontWeight={heading ? FONT_WEIGHT.semibold : FONT_WEIGHT.normal}
            fill={heading ? INK : SOFT_INK}
          >
            {text}
          </text>
        );
      })}
    </g>
  );
};

const Code = ({
  lines
}: {
  lines: Extract<TextPreview, { kind: "code" }>["lines"];
}) => (
  <g fontSize="5" style={{ fontFamily: MONO }}>
    {lines.map((tokens, index) => (
      <text key={index} x={LEFT} y={TOP + index * 7}>
        {tokens.map(({ kind, text }, token) => (
          <tspan key={token} fill={TOKEN_COLOR[kind]}>
            {/* SVG text collapses plain spaces, and with them the indent. */}
            {text.replace(/ /g, "\u00a0")}
          </tspan>
        ))}
      </text>
    ))}
  </g>
);

const TableCells = ({
  rows,
  color
}: {
  rows: string[][];
  color: string;
}) => {
  const columns = Math.max(1, ...rows.map((row) => row.length));
  const width = 84 / columns;
  const chars = Math.floor((width - 4) / 2.9);
  return (
    <g fontSize="5.4" style={{ fontFamily: SANS }}>
      <rect x="8" y="8" width="84" height="10" fill={color} opacity="0.35" />
      {rows.map((row, y) => (
        <g key={y}>
          <path d={`M8 ${18 + y * 10}h84`} stroke={RULE} strokeWidth="0.4" />
          {row.map((cell, x) => (
            <text
              key={x}
              x={11 + x * width}
              y={15 + y * 10}
              fill={y === 0 ? INK : SOFT_INK}
              fontWeight={y === 0 ? FONT_WEIGHT.semibold : FONT_WEIGHT.normal}
            >
              {cell.slice(0, chars)}
            </text>
          ))}
        </g>
      ))}
      {Array.from({ length: columns - 1 }, (_, x) => (
        <path
          key={x}
          d={`M${8 + (x + 1) * width} 8v100`}
          stroke={RULE}
          strokeWidth="0.4"
        />
      ))}
    </g>
  );
};

/** The top of the file's page. It runs out of the bottom of the tile. */
export const TextPage = ({
  preview,
  color
}: {
  preview: TextPreview;
  color: string;
}) => {
  let content: ReactNode;
  switch (preview.kind) {
    case "prose":
      content = <Prose lines={preview.lines} />;
      break;
    case "code":
      content = <Code lines={preview.lines} />;
      break;
    case "table":
      content = <TableCells rows={preview.rows} color={color} />;
      break;
  }
  return (
    <svg
      viewBox="0 0 100 100"
      preserveAspectRatio="xMidYMin slice"
      width="100%"
      height="100%"
      style={{ display: "block" }}
    >
      <rect x="8" y="8" width="84" height="100" rx="2.5" fill={PAPER} />
      {/* Clips long lines at the page's edge. */}
      <svg x="8" y="8" width="84" height="100" viewBox="8 8 84 100">
        {content}
      </svg>
    </svg>
  );
};

/** A sheet with a folded corner and the file's type on it. */
const FilePage = ({ label, color }: { label: string; color: string }) => (
  <svg
    viewBox="0 0 100 72"
    preserveAspectRatio="xMidYMid meet"
    width="100%"
    height="100%"
    style={{ display: "block" }}
  >
    <path
      d="M31 12a4 4 0 0 1 4-4h20l14 14v38a4 4 0 0 1-4 4H35a4 4 0 0 1-4-4z"
      fill={PAPER}
      stroke={RULE}
      strokeWidth="0.6"
    />
    <path d="M55 8l14 14H58a3 3 0 0 1-3-3z" fill={color} />
    <text
      x="50"
      y="47"
      textAnchor="middle"
      fontSize={label.length > 5 ? 7 : label.length > 4 ? 8 : 11}
      fontWeight={FONT_WEIGHT.semibold}
      fill={`color-mix(in srgb, ${color} 65%, var(--palette-common-black))`}
      style={{ fontFamily: SANS }}
    >
      {label.toUpperCase()}
    </text>
  </svg>
);

export default FilePage;
