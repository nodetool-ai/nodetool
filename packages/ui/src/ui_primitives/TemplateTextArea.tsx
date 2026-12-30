import { useRef, type UIEvent } from "react";
import { TextInput, type TextInputProps } from "./TextInput.js";
import { cn } from "../editor_ui/editorUtils.js";

interface TemplateTextAreaProps
  extends Omit<TextInputProps, "value" | "slotProps"> {
  value: string;
  slotProps?: Pick<NonNullable<TextInputProps["slotProps"]>, "formHelperText">;
}

/** Highlights template placeholders while retaining a native, editable textarea. */
export const TemplateTextArea = ({
  value,
  slotProps,
  className,
  sx,
  ...props
}: TemplateTextAreaProps) => {
  const highlightsRef = useRef<HTMLDivElement>(null);
  const parts = value.split(/(\{\{[^{}]+\}\})/g);

  const syncScroll = (event: UIEvent<HTMLTextAreaElement>) => {
    if (highlightsRef.current) {
      highlightsRef.current.scrollTop = event.currentTarget.scrollTop;
      highlightsRef.current.scrollLeft = event.currentTarget.scrollLeft;
    }
  };

  return (
    <TextInput
      {...props}
      value={value}
      multiline
      className={cn("nt-template-textarea", className)}
      slotProps={{
        ...slotProps,
        input: {
          startAdornment: (
            <div
              ref={highlightsRef}
              className="nt-template-highlights template-highlights"
              aria-hidden="true"
            >
              {parts.map((part, index) =>
                index % 2 === 1 ? <mark key={index}>{part}</mark> : part
              )}
              {"\u200b"}
            </div>
          )
        },
        htmlInput: { onScroll: syncScroll }
      }}
      sx={sx}
    />
  );
};
