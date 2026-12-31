import "./output.css";

export const OUTPUT_SURFACE_CLASS = "nt-output-surface";
export const OUTPUT_SURFACE_NO_ACTIONS_CLASS = "nt-output-surface--no-actions";

export const outputClassName = (hasActions = true, extra?: string): string => {
  const base = hasActions
    ? OUTPUT_SURFACE_CLASS
    : `${OUTPUT_SURFACE_CLASS} ${OUTPUT_SURFACE_NO_ACTIONS_CLASS}`;
  return extra ? `${base} ${extra}` : base;
};
