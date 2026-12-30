import { lazy, memo } from "react";
import { TextArea as Field, type TextAreaProps } from "@nodetool-ai/ui-mui-compat";

const TextAssistButton = lazy(() => import("../text_assist/TextAssistButton"));

export type { TextAreaProps };

export const TextArea = memo(function TextArea(props: TextAreaProps) {
  return <Field assistButton={TextAssistButton} {...props} />;
});
