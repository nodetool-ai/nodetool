import { forwardRef, memo } from "react";
import { SearchInput as Input, type SearchInputProps } from "@nodetool-ai/ui-mui-compat";
import { useAutoFocusEnabled } from "../../hooks/useAutoFocusEnabled";

export type { SearchInputProps };

export const SearchInput = memo(forwardRef<HTMLInputElement, SearchInputProps>(function SearchInput(props, ref) {
  const autoFocusEnabled = useAutoFocusEnabled();
  return <Input ref={ref} autoFocusEnabled={autoFocusEnabled} {...props} />;
}));

export default SearchInput;
