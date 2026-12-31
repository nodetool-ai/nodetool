import { DATA_TYPES } from "../../config/data_types";

const DATA_TYPE_STYLE_ID = "nt-node-editor-data-type-styles";

let cachedCss: string | null = null;

/** Generate CSS rules for React Flow handles, edges, and node-menu data-type accents. */
export const generateCSS = (): string => {
  if (cachedCss !== null) {
    return cachedCss;
  }

  let s =
    ".react-flow__edge.selected .react-flow__edge-path, .react-flow__edge:focus .react-flow__edge-path, .react-flow__edge:focus-visible .react-flow__edge-path { stroke: #fff; }";

  for (const key in DATA_TYPES) {
    const dataType = DATA_TYPES[key];
    const { color, textColor, slug } = dataType;
    s += `
      .node-menu ul li.${slug} { border-left: 4px solid ${color}; }
      .react-flow g.custom-connection-line path.${slug} {
        stroke-width: 2;
        stroke: ${color};
      }
      .react-flow g.custom-connection-line rect.${slug} {
        stroke-width: 2;
        fill: ${color};
      }
      .react-flow .react-flow__edge.${slug} .react-flow__edge-path {
        stroke-width: 2;
      }
      .react-flow .react-flow__edge.${slug} .react-flow__edge-textwrapper .react-flow__edge-textbg {
        fill: ${color};
      }
      .react-flow__edge.${slug} .react-flow__edge-textwrapper .react-flow__edge-text {
        stroke-width: 2;
        fill: ${textColor};
      }
      .react-flow__handle-left.${slug},
      .react-flow__handle-right.${slug} {
        background-color: ${color};
      }
    `;
  }

  cachedCss = s;
  return cachedCss;
};

/** Inject data-type handle/edge CSS once into document.head. */
export const ensureDataTypeCSS = (): void => {
  if (typeof document === "undefined" || document.getElementById(DATA_TYPE_STYLE_ID)) {
    return;
  }
  const style = document.createElement("style");
  style.id = DATA_TYPE_STYLE_ID;
  style.textContent = generateCSS();
  document.head.appendChild(style);
};
