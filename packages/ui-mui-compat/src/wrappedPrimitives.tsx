/**
 * MUI `sx` / system-prop / slot-`sx` compatibility wrappers for every React
 * primitive exported by `@nodetool-ai/ui` and `@nodetool-ai/ui/editor`.
 *
 * Every wrapper compiles `sx` and MUI system shorthands into top-level
 * `@layer nt.overrides` via `withMuiSx.tsx` and adds zero style-compilation
 * overhead when `sx` and MUI system props are absent.
 */

import React, {
  forwardRef,
  type ComponentPropsWithoutRef,
  type ComponentRef,
  type ComponentType,
  type ElementType,
  type ReactElement,
  type Ref
} from "react";
import type { SelectChangeEvent } from "@mui/material";
import type { SxProps, Theme } from "@mui/material/styles";
import type { SystemProps } from "@mui/system";
import * as UI from "@nodetool-ai/ui";
import {
  EditorActivationCover as BaseEditorActivationCover,
  NodeTextPreview as BaseNodeTextPreview,
  type EditorActivationCoverProps as BaseEditorActivationCoverProps,
  type EditorMenuProps as BaseEditorMenuProps,
  type NodeTextPreviewProps as BaseNodeTextPreviewProps
} from "@nodetool-ai/ui/editor";
import {
  extractMuiSystemProps,
  isDottedPaletteColor,
  joinClassNames,
  mergeSxProps,
  useSxClassName,
  withMuiSx,
  withMuiSystemSx,
  type MuiSxComponent,
  type MuiSystemCompatProps,
  type WithMuiSxProps
} from "./withMuiSx.js";

// ---------------------------------------------------------------------------
// Internal helpers for multi-slot primitives & typography wrappers
// ---------------------------------------------------------------------------

type AnyBaseComponent = ComponentType<Record<string, unknown>>;

type SlotObjectWithSx = Record<string, unknown> & {
  className?: string;
  style?: React.CSSProperties;
  sx?: SxProps<Theme>;
  onClick?: React.MouseEventHandler<HTMLElement>;
};

type SlotInput =
  | SlotObjectWithSx
  | ((ownerState: Record<string, unknown>) => SlotObjectWithSx | undefined)
  | undefined;

function readSlot(slot: unknown): SlotObjectWithSx | undefined {
  if (typeof slot === "function") {
    const resolved = (slot as (ownerState: unknown) => unknown)({});
    return typeof resolved === "object" && resolved !== null
      ? (resolved as SlotObjectWithSx)
      : undefined;
  }
  return typeof slot === "object" && slot !== null
    ? (slot as SlotObjectWithSx)
    : undefined;
}

function stripSlotSxWithClass(
  slot: SlotObjectWithSx | undefined,
  sxClass: string | undefined
): Record<string, unknown> | undefined {
  if (!slot && !sxClass) {
    return undefined;
  }
  if (!slot) {
    return { className: sxClass };
  }
  const { sx: _sx, className, ...rest } = slot;
  const mergedClassName = joinClassNames(className, sxClass);
  return {
    ...rest,
    ...(mergedClassName !== undefined ? { className: mergedClassName } : undefined)
  };
}

function withMuiTypographySx<TComponent extends ElementType>(
  BaseComponent: TComponent,
  reservedKeys: ReadonlySet<string>,
  displayName: string
) {
  type BaseProps = ComponentPropsWithoutRef<TComponent>;
  type WrappedProps = BaseProps & MuiSystemCompatProps<BaseProps>;
  const Base = BaseComponent as unknown as AnyBaseComponent;

  const Wrapped = forwardRef<HTMLElement, WrappedProps>((props, ref) => {
    const raw = props as unknown as Record<string, unknown>;
    const rawColor = raw.color;
    const hasDottedColor = isDottedPaletteColor(rawColor);
    const { sx: extractedSx, rest } = extractMuiSystemProps(raw, reservedKeys);

    let effectiveSx = extractedSx;
    let finalRest = rest;
    if (hasDottedColor) {
      effectiveSx = mergeSxProps({ color: rawColor }, extractedSx);
      const { color: _c, ...withoutColor } = rest;
      finalRest = withoutColor;
    }

    const sxClass = useSxClassName(effectiveSx);
    const existingClassName = finalRest.className as string | undefined;
    const mergedClassName =
      sxClass === undefined
        ? existingClassName
        : joinClassNames(existingClassName, sxClass);

    return (
      <Base
        {...finalRest}
        {...(mergedClassName !== undefined ? { className: mergedClassName } : undefined)}
        {...(ref !== null ? { ref } : undefined)}
      />
    );
  });

  Wrapped.displayName = displayName;
  return Wrapped;
}

// ---------------------------------------------------------------------------
// Polymorphic Box with full MUI SystemProps + sx
// ---------------------------------------------------------------------------

export type BoxProps<C extends ElementType = "div"> = {
  component?: C;
  sx?: SxProps<Theme>;
  classes?: Record<string, string>;
} & Omit<SystemProps<Theme>, "component"> &
  Omit<
    React.ComponentPropsWithoutRef<C>,
    keyof SystemProps<Theme> | "component" | "sx"
  > &
  Partial<
    Pick<
      UI.BoxProps,
      | "href"
      | "target"
      | "rel"
      | "download"
      | "type"
      | "disabled"
      | "htmlFor"
      | "src"
      | "alt"
      | "name"
      | "value"
      | "readOnly"
      | "placeholder"
      | "maxLength"
      | "rows"
      | "cols"
      | "min"
      | "max"
      | "step"
    >
  >;

interface CompatBoxComponent {
  <C extends ElementType = "div">(
    props: BoxProps<C> & { ref?: Ref<ComponentRef<C>> }
  ): ReactElement | null;
  displayName?: string;
}

const BaseBoxAny = UI.Box as unknown as AnyBaseComponent;

const BoxInner = forwardRef<HTMLElement, Record<string, unknown>>(
  (props, ref) => {
    const { sx, rest } = extractMuiSystemProps(props);
    const sxClass = useSxClassName(sx);
    const existingClassName = rest.className as string | undefined;
    const mergedClassName =
      sxClass === undefined
        ? existingClassName
        : joinClassNames(existingClassName, sxClass);

    return (
      <BaseBoxAny
        {...rest}
        {...(mergedClassName !== undefined ? { className: mergedClassName } : undefined)}
        {...(ref !== null ? { ref } : undefined)}
      />
    );
  }
);

BoxInner.displayName = "Box";

export const Box: CompatBoxComponent = BoxInner as unknown as CompatBoxComponent;

// ---------------------------------------------------------------------------
// Multi-slot overlay & input wrappers (Dialog, Popover, ContextMenu,
// EditorMenu, Tooltip, TextInput, TextArea, TemplateTextArea, NodeTextField,
// SearchInput, Autocomplete)
// ---------------------------------------------------------------------------

export interface CompatDialogSlotProps {
  root?: SlotInput;
  paper?: SlotInput;
  backdrop?: SlotInput;
  transition?: SlotInput;
  container?: SlotInput;
  [key: string]: unknown;
}

export type DialogProps = Omit<
  UI.DialogProps,
  "slotProps" | "PaperProps" | "BackdropProps"
> & {
  sx?: SxProps<Theme>;
  slotProps?: CompatDialogSlotProps;
  PaperProps?: SlotObjectWithSx;
  BackdropProps?: SlotObjectWithSx;
  PaperComponent?: ElementType;
  BackdropComponent?: ElementType;
  TransitionComponent?: ElementType;
  TransitionProps?: Record<string, unknown>;
  transitionDuration?: number | { appear?: number; enter?: number; exit?: number };
  closeAfterTransition?: boolean;
  disablePortal?: boolean;
  slots?: Record<string, unknown>;
  classes?: Record<string, string>;
  onTransitionEnter?: () => void;
  onTransitionExited?: () => void;
};

const BaseDialogAny = UI.Dialog as unknown as AnyBaseComponent;

export const Dialog = forwardRef<HTMLDivElement, DialogProps>((props, ref) => {
  const {
    sx,
    className,
    slotProps,
    PaperProps,
    BackdropProps,
    classes: _classes,
    ...rest
  } = props;

  const rootSlot = readSlot(slotProps?.root);
  const paperSlot = readSlot(slotProps?.paper) ?? readSlot(PaperProps);
  const backdropSlot = readSlot(slotProps?.backdrop) ?? readSlot(BackdropProps);

  const rootSxClass = useSxClassName(mergeSxProps(sx, rootSlot?.sx));
  const paperSxClass = useSxClassName(paperSlot?.sx);
  const backdropSxClass = useSxClassName(backdropSlot?.sx);

  const mergedClassName = joinClassNames(className, rootSxClass);
  const nextSlotProps =
    slotProps || PaperProps || BackdropProps || paperSxClass || backdropSxClass
      ? {
          ...slotProps,
          ...(rootSlot ? { root: stripSlotSxWithClass(rootSlot, undefined) } : undefined),
          ...(paperSlot || paperSxClass
            ? { paper: stripSlotSxWithClass(paperSlot, paperSxClass) }
            : undefined),
          ...(backdropSlot || backdropSxClass
            ? { backdrop: stripSlotSxWithClass(backdropSlot, backdropSxClass) }
            : undefined)
        }
      : undefined;

  return (
    <BaseDialogAny
      {...rest}
      {...(mergedClassName !== undefined ? { className: mergedClassName } : undefined)}
      {...(paperSxClass !== undefined
        ? { paperClassName: joinClassNames((rest as { paperClassName?: string }).paperClassName, paperSxClass) }
        : undefined)}
      {...(backdropSxClass !== undefined
        ? { backdropClassName: joinClassNames((rest as { backdropClassName?: string }).backdropClassName, backdropSxClass) }
        : undefined)}
      {...(nextSlotProps !== undefined ? { slotProps: nextSlotProps } : undefined)}
      {...(ref !== null ? { ref } : undefined)}
    />
  );
});
Dialog.displayName = "Dialog";

export interface CompatPopoverSlotProps {
  root?: SlotInput;
  paper?: SlotInput;
  backdrop?: SlotInput;
  transition?: SlotInput;
  [key: string]: unknown;
}

export type PopoverProps = Omit<
  UI.PopoverProps,
  "slotProps" | "PaperProps" | "BackdropProps"
> & {
  sx?: SxProps<Theme>;
  paperSx?: SxProps<Theme>;
  slotProps?: CompatPopoverSlotProps;
  PaperProps?: SlotObjectWithSx;
  BackdropProps?: SlotObjectWithSx;
  transitionDuration?:
    | number
    | "auto"
    | { appear?: number; enter?: number; exit?: number };
  classes?: Record<string, string>;
};

const BasePopoverAny = UI.Popover as unknown as AnyBaseComponent;

export const Popover = forwardRef<HTMLDivElement, PopoverProps>((props, ref) => {
  const {
    sx,
    paperSx,
    className,
    paperClassName,
    slotProps,
    PaperProps,
    BackdropProps,
    classes: _classes,
    ...rest
  } = props;

  const rootSlot = readSlot(slotProps?.root);
  const paperSlot = readSlot(slotProps?.paper) ?? readSlot(PaperProps);
  const backdropSlot = readSlot(slotProps?.backdrop) ?? readSlot(BackdropProps);

  const rootSxClass = useSxClassName(mergeSxProps(sx, rootSlot?.sx));
  const paperSxClass = useSxClassName(mergeSxProps(paperSlot?.sx, paperSx));
  const backdropSxClass = useSxClassName(backdropSlot?.sx);

  const mergedClassName = joinClassNames(className, rootSxClass);
  const mergedPaperClassName = joinClassNames(paperClassName, paperSxClass);

  const nextSlotProps =
    slotProps || PaperProps || BackdropProps
      ? {
          ...slotProps,
          ...(rootSlot ? { root: stripSlotSxWithClass(rootSlot, undefined) } : undefined),
          ...(paperSlot ? { paper: stripSlotSxWithClass(paperSlot, undefined) } : undefined),
          ...(backdropSlot || backdropSxClass
            ? { backdrop: stripSlotSxWithClass(backdropSlot, backdropSxClass) }
            : undefined)
        }
      : undefined;

  return (
    <BasePopoverAny
      {...rest}
      {...(mergedClassName !== undefined ? { className: mergedClassName } : undefined)}
      {...(mergedPaperClassName !== undefined
        ? { paperClassName: mergedPaperClassName }
        : undefined)}
      {...(nextSlotProps !== undefined ? { slotProps: nextSlotProps } : undefined)}
      {...(ref !== null ? { ref } : undefined)}
    />
  );
});
Popover.displayName = "Popover";

export interface CompatMenuSlotProps {
  root?: SlotInput;
  paper?: SlotInput;
  list?: SlotInput;
  backdrop?: SlotInput;
  transition?: SlotInput;
  [key: string]: unknown;
}

export type ContextMenuProps = Omit<
  UI.ContextMenuProps,
  "slotProps" | "PaperProps" | "MenuListProps" | "BackdropProps"
> & {
  sx?: SxProps<Theme>;
  paperSx?: SxProps<Theme>;
  listSx?: SxProps<Theme>;
  slotProps?: CompatMenuSlotProps;
  PaperProps?: SlotObjectWithSx;
  MenuListProps?: SlotObjectWithSx;
  BackdropProps?: SlotObjectWithSx;
  transitionDuration?:
    | number
    | "auto"
    | { appear?: number; enter?: number; exit?: number };
  classes?: Record<string, string>;
};

const BaseContextMenuAny = UI.ContextMenu as unknown as AnyBaseComponent;

export const ContextMenu = forwardRef<HTMLDivElement, ContextMenuProps>(
  (props, ref) => {
    const {
      sx,
      paperSx,
      listSx,
      className,
      slotProps,
      PaperProps,
      MenuListProps,
      BackdropProps,
      classes: _classes,
      ...rest
    } = props;

    const rootSlot = readSlot(slotProps?.root);
    const paperSlot = readSlot(slotProps?.paper) ?? readSlot(PaperProps);
    const listSlot = readSlot(slotProps?.list) ?? readSlot(MenuListProps);
    const backdropSlot = readSlot(slotProps?.backdrop) ?? readSlot(BackdropProps);

    const rootSxClass = useSxClassName(mergeSxProps(sx, rootSlot?.sx));
    const paperSxClass = useSxClassName(mergeSxProps(paperSlot?.sx, paperSx));
    const listSxClass = useSxClassName(mergeSxProps(listSlot?.sx, listSx));
    const backdropSxClass = useSxClassName(backdropSlot?.sx);

    const mergedClassName = joinClassNames(className, rootSxClass);
    const existingPaperClass = (rest as { paperClassName?: string }).paperClassName;
    const existingListClass = (rest as { listClassName?: string }).listClassName;
    const mergedPaperClassName = joinClassNames(existingPaperClass, paperSxClass);
    const mergedListClassName = joinClassNames(existingListClass, listSxClass);

    const nextSlotProps =
      slotProps || PaperProps || MenuListProps || BackdropProps || paperSxClass || listSxClass || backdropSxClass
        ? {
            ...slotProps,
            ...(rootSlot ? { root: stripSlotSxWithClass(rootSlot, undefined) } : undefined),
            ...(paperSlot || paperSxClass
              ? { paper: stripSlotSxWithClass(paperSlot, paperSxClass) }
              : undefined),
            ...(listSlot || listSxClass
              ? { list: stripSlotSxWithClass(listSlot, listSxClass) }
              : undefined),
            ...(backdropSlot || backdropSxClass
              ? { backdrop: stripSlotSxWithClass(backdropSlot, backdropSxClass) }
              : undefined)
          }
        : undefined;

    return (
      <BaseContextMenuAny
        {...rest}
        {...(mergedClassName !== undefined ? { className: mergedClassName } : undefined)}
        {...(mergedPaperClassName !== undefined
          ? { paperClassName: mergedPaperClassName }
          : undefined)}
        {...(mergedListClassName !== undefined
          ? { listClassName: mergedListClassName }
          : undefined)}
        {...(nextSlotProps !== undefined ? { slotProps: nextSlotProps } : undefined)}
        {...(ref !== null ? { ref } : undefined)}
      />
    );
  }
);
ContextMenu.displayName = "ContextMenu";

export type EditorMenuProps = Omit<
  BaseEditorMenuProps,
  "slotProps" | "PaperProps" | "MenuListProps" | "BackdropProps"
> & {
  sx?: SxProps<Theme>;
  paperSx?: SxProps<Theme>;
  listSx?: SxProps<Theme>;
  slotProps?: CompatMenuSlotProps;
  PaperProps?: SlotObjectWithSx;
  MenuListProps?: SlotObjectWithSx;
  BackdropProps?: SlotObjectWithSx;
  transitionDuration?:
    | number
    | "auto"
    | { appear?: number; enter?: number; exit?: number };
  classes?: Record<string, string>;
};

const BaseEditorMenuAny = UI.EditorMenu as unknown as AnyBaseComponent;

export const EditorMenu = forwardRef<HTMLDivElement, EditorMenuProps>(
  (props, ref) => {
    const {
      sx,
      paperSx,
      listSx,
      className,
      paperClassName,
      listClassName,
      slotProps,
      PaperProps,
      MenuListProps,
      BackdropProps,
      classes: _classes,
      ...rest
    } = props;

    const rootSlot = readSlot(slotProps?.root);
    const paperSlot = readSlot(slotProps?.paper) ?? readSlot(PaperProps);
    const listSlot = readSlot(slotProps?.list) ?? readSlot(MenuListProps);
    const backdropSlot = readSlot(slotProps?.backdrop) ?? readSlot(BackdropProps);

    const rootSxClass = useSxClassName(mergeSxProps(sx, rootSlot?.sx));
    const paperSxClass = useSxClassName(mergeSxProps(paperSlot?.sx, paperSx));
    const listSxClass = useSxClassName(mergeSxProps(listSlot?.sx, listSx));
    const backdropSxClass = useSxClassName(backdropSlot?.sx);

    const mergedClassName = joinClassNames(className, rootSxClass);
    const mergedPaperClassName = joinClassNames(paperClassName, paperSxClass);
    const mergedListClassName = joinClassNames(listClassName, listSxClass);

    const nextSlotProps =
      slotProps || PaperProps || MenuListProps || BackdropProps
        ? {
            ...slotProps,
            ...(rootSlot ? { root: stripSlotSxWithClass(rootSlot, undefined) } : undefined),
            ...(paperSlot ? { paper: stripSlotSxWithClass(paperSlot, undefined) } : undefined),
            ...(listSlot ? { list: stripSlotSxWithClass(listSlot, undefined) } : undefined),
            ...(backdropSlot || backdropSxClass
              ? { backdrop: stripSlotSxWithClass(backdropSlot, backdropSxClass) }
              : undefined)
          }
        : undefined;

    return (
      <BaseEditorMenuAny
        {...rest}
        {...(mergedClassName !== undefined ? { className: mergedClassName } : undefined)}
        {...(mergedPaperClassName !== undefined
          ? { paperClassName: mergedPaperClassName }
          : undefined)}
        {...(mergedListClassName !== undefined
          ? { listClassName: mergedListClassName }
          : undefined)}
        {...(nextSlotProps !== undefined ? { slotProps: nextSlotProps } : undefined)}
        {...(ref !== null ? { ref } : undefined)}
      />
    );
  }
);
EditorMenu.displayName = "EditorMenu";

export interface CompatTooltipSlotProps {
  tooltip?: SlotInput;
  popper?: SlotInput;
  arrow?: SlotInput;
  transition?: SlotInput;
  [key: string]: unknown;
}

export type TooltipProps = Omit<UI.TooltipProps, "slotProps"> & {
  sx?: SxProps<Theme>;
  slotProps?: CompatTooltipSlotProps;
  enterTouchDelay?: number;
  leaveTouchDelay?: number;
  classes?: Record<string, string>;
};

const BaseTooltipAny = UI.Tooltip as unknown as AnyBaseComponent;

export const Tooltip = forwardRef<HTMLElement, TooltipProps>((props, ref) => {
  const {
    sx,
    className,
    slotProps,
    enterTouchDelay: _enterTouchDelay,
    leaveTouchDelay: _leaveTouchDelay,
    classes: _classes,
    ...rest
  } = props;

  const tooltipSlot = readSlot(slotProps?.tooltip);
  const popperSlot = readSlot(slotProps?.popper);

  const rootSxClass = useSxClassName(sx);
  const tooltipSxClass = useSxClassName(tooltipSlot?.sx);
  const popperSxClass = useSxClassName(popperSlot?.sx);

  const mergedClassName = joinClassNames(className, rootSxClass);
  const nextSlotProps =
    slotProps || tooltipSxClass || popperSxClass
      ? {
          ...slotProps,
          ...(tooltipSlot || tooltipSxClass
            ? { tooltip: stripSlotSxWithClass(tooltipSlot, tooltipSxClass) }
            : undefined),
          ...(popperSlot || popperSxClass
            ? { popper: stripSlotSxWithClass(popperSlot, popperSxClass) }
            : undefined)
        }
      : undefined;

  return (
    <BaseTooltipAny
      {...rest}
      {...(mergedClassName !== undefined ? { className: mergedClassName } : undefined)}
      {...(nextSlotProps !== undefined ? { slotProps: nextSlotProps } : undefined)}
      {...(ref !== null ? { ref } : undefined)}
    />
  );
});
Tooltip.displayName = "Tooltip";

export interface CompatInputSlotProps {
  input?: SlotInput;
  htmlInput?: SlotInput;
  inputLabel?: SlotInput;
  formHelperText?: SlotInput;
}

export type TextInputLikeCompatProps<TComponent extends ElementType> = Omit<
  ComponentPropsWithoutRef<TComponent>,
  "slotProps" | "InputProps" | "FormHelperTextProps" | "inputRef" | "spellCheck"
> & {
  sx?: SxProps<Theme>;
  slotProps?: CompatInputSlotProps;
  InputProps?: SlotObjectWithSx;
  InputLabelProps?: SlotObjectWithSx;
  FormHelperTextProps?: React.HTMLAttributes<HTMLParagraphElement> | SlotObjectWithSx;
  inputRef?: Ref<HTMLElement>;
  label?: React.ReactNode;
  tabIndex?: number;
  spellCheck?: React.HTMLAttributes<HTMLElement>["spellCheck"];
  onPointerDown?: React.PointerEventHandler<HTMLDivElement>;
  classes?: Record<string, string>;
};

function wrapTextInputLike<TComponent extends ElementType>(
  BaseComponent: TComponent,
  displayName: string
): React.ForwardRefExoticComponent<
  React.PropsWithoutRef<TextInputLikeCompatProps<TComponent>> &
    React.RefAttributes<HTMLElement>
> {
  type WrappedProps = TextInputLikeCompatProps<TComponent>;
  const Base = BaseComponent as unknown as AnyBaseComponent;

  const Wrapped = forwardRef<HTMLElement, WrappedProps>((props, ref) => {
    const {
      sx,
      className,
      slotProps,
      InputProps,
      InputLabelProps: _inputLabelProps,
      FormHelperTextProps,
      classes: _classes,
      ...rest
    } = props as WrappedProps & { className?: string };

    const inputSlot = readSlot(slotProps?.input) ?? readSlot(InputProps);
    const helperSlot =
      readSlot(slotProps?.formHelperText) ?? readSlot(FormHelperTextProps);

    const rootSxClass = useSxClassName(sx);
    const inputSxClass = useSxClassName(inputSlot?.sx);
    const helperSxClass = useSxClassName(helperSlot?.sx);

    const mergedClassName = joinClassNames(className, rootSxClass);
    const nextSlotProps =
      slotProps || InputProps || FormHelperTextProps || inputSxClass || helperSxClass
        ? {
            ...slotProps,
            ...(inputSlot || inputSxClass
              ? { input: stripSlotSxWithClass(inputSlot, inputSxClass) }
              : undefined),
            ...(helperSlot || helperSxClass
              ? { formHelperText: stripSlotSxWithClass(helperSlot, helperSxClass) }
              : undefined)
          }
        : undefined;

    return (
      <Base
        {...rest}
        {...(mergedClassName !== undefined ? { className: mergedClassName } : undefined)}
        {...(nextSlotProps !== undefined ? { slotProps: nextSlotProps } : undefined)}
        {...(ref !== null ? { ref } : undefined)}
      />
    );
  });

  Wrapped.displayName = displayName;
  return Wrapped;
}

export const TextInput = wrapTextInputLike(UI.TextInput, "TextInput");
export type TextInputProps = ComponentPropsWithoutRef<typeof TextInput>;

export const TextArea = wrapTextInputLike(UI.TextArea, "TextArea");
export type TextAreaProps = ComponentPropsWithoutRef<typeof TextArea>;

export const TemplateTextArea: React.ForwardRefExoticComponent<
  React.PropsWithoutRef<TextInputLikeCompatProps<typeof UI.TemplateTextArea>> &
    React.RefAttributes<HTMLElement>
> = wrapTextInputLike(UI.TemplateTextArea, "TemplateTextArea");
export type TemplateTextAreaProps = TextInputLikeCompatProps<
  typeof UI.TemplateTextArea
>;

export const NodeTextField = wrapTextInputLike(
  UI.NodeTextField,
  "NodeTextField"
);
export type NodeTextFieldProps = ComponentPropsWithoutRef<typeof NodeTextField>;

export const SearchInput = wrapTextInputLike(UI.SearchInput, "SearchInput");
export type SearchInputProps = ComponentPropsWithoutRef<typeof SearchInput>;

// Autocomplete (generic + slotProps.{popper,listbox,paper}.sx)
export interface CompatAutocompleteSlotProps {
  popper?: SlotInput;
  listbox?: SlotInput;
  paper?: SlotInput;
  clearIndicator?: SlotInput;
  popupIndicator?: SlotInput;
  [key: string]: unknown;
}

export type AutocompleteProps<
  T = UI.AutocompleteOption,
  Multiple extends boolean | undefined = false,
  FreeSolo extends boolean | undefined = false
> = Omit<UI.AutocompleteProps<T, Multiple, FreeSolo>, "slotProps"> & {
  sx?: SxProps<Theme>;
  slotProps?: CompatAutocompleteSlotProps;
  autoSelect?: boolean;
  renderInput?: (params: Record<string, unknown>) => React.ReactNode;
};

const BaseAutocompleteAny = UI.Autocomplete as unknown as AnyBaseComponent;

function AutocompleteInner<
  T = UI.AutocompleteOption,
  Multiple extends boolean | undefined = false,
  FreeSolo extends boolean | undefined = false
>(
  props: AutocompleteProps<T, Multiple, FreeSolo>,
  ref: Ref<HTMLDivElement>
): ReactElement {
  const { sx, className, slotProps, ...rest } = props as AutocompleteProps<
    T,
    Multiple,
    FreeSolo
  > & { className?: string };

  const popperSlot = readSlot(slotProps?.popper);
  const listboxSlot = readSlot(slotProps?.listbox);
  const paperSlot = readSlot(slotProps?.paper);

  const rootSxClass = useSxClassName(sx);
  const popperSxClass = useSxClassName(popperSlot?.sx);
  const listboxSxClass = useSxClassName(listboxSlot?.sx);
  const paperSxClass = useSxClassName(paperSlot?.sx);

  const mergedClassName = joinClassNames(className, rootSxClass);
  const nextSlotProps =
    slotProps || popperSxClass || listboxSxClass || paperSxClass
      ? {
          ...slotProps,
          ...(popperSlot || popperSxClass
            ? { popper: stripSlotSxWithClass(popperSlot, popperSxClass) }
            : undefined),
          ...(listboxSlot || listboxSxClass
            ? { listbox: stripSlotSxWithClass(listboxSlot, listboxSxClass) }
            : undefined),
          ...(paperSlot || paperSxClass
            ? { paper: stripSlotSxWithClass(paperSlot, paperSxClass) }
            : undefined)
        }
      : undefined;

  return (
    <BaseAutocompleteAny
      {...rest}
      {...(mergedClassName !== undefined ? { className: mergedClassName } : undefined)}
      {...(nextSlotProps !== undefined ? { slotProps: nextSlotProps } : undefined)}
      {...(ref !== null ? { ref } : undefined)}
    />
  );
}

export const Autocomplete = forwardRef(AutocompleteInner) as <
  T = UI.AutocompleteOption,
  Multiple extends boolean | undefined = false,
  FreeSolo extends boolean | undefined = false
>(
  props: AutocompleteProps<T, Multiple, FreeSolo> & {
    ref?: Ref<HTMLDivElement>;
  }
) => ReactElement;

// ---------------------------------------------------------------------------
// Generic primitives preserving `<T>` type parameters
// ---------------------------------------------------------------------------

export type VirtualListProps<T> = UI.VirtualListProps<T> & WithMuiSxProps;
const BaseVirtualListAny = UI.VirtualList as unknown as AnyBaseComponent;

function VirtualListInner<T>(
  props: VirtualListProps<T>,
  ref: Ref<UI.VirtualListHandle>
): ReactElement {
  const { sx, className, ...rest } = props;
  const sxClass = useSxClassName(sx);
  const mergedClassName = joinClassNames(className, sxClass);
  return (
    <BaseVirtualListAny
      {...rest}
      {...(mergedClassName !== undefined ? { className: mergedClassName } : undefined)}
      {...(ref !== null ? { ref } : undefined)}
    />
  );
}

export const VirtualList = forwardRef(VirtualListInner) as <T>(
  props: VirtualListProps<T> & { ref?: Ref<UI.VirtualListHandle> }
) => ReactElement;

export type ModeSwitchProps<T extends string> = UI.ModeSwitchProps<T> &
  WithMuiSxProps;
const BaseModeSwitchAny = UI.ModeSwitch as unknown as AnyBaseComponent;

export function ModeSwitch<T extends string>(
  props: ModeSwitchProps<T>
): ReactElement {
  const { sx, className, ...rest } = props as ModeSwitchProps<T> & {
    className?: string;
  };
  const sxClass = useSxClassName(sx);
  const mergedClassName = joinClassNames(className, sxClass);
  return (
    <BaseModeSwitchAny
      {...rest}
      {...(mergedClassName !== undefined ? { className: mergedClassName } : undefined)}
    />
  );
}

export type DocumentListPanelProps<T extends UI.DocumentListPanelDocument> =
  UI.DocumentListPanelProps<T> & WithMuiSxProps;
const BaseDocumentListPanelAny =
  UI.DocumentListPanel as unknown as AnyBaseComponent;

export function DocumentListPanel<T extends UI.DocumentListPanelDocument>(
  props: DocumentListPanelProps<T>
): ReactElement {
  const { sx, className, ...rest } = props as DocumentListPanelProps<T> & {
    className?: string;
  };
  const sxClass = useSxClassName(sx);
  const mergedClassName = joinClassNames(className, sxClass);
  return (
    <BaseDocumentListPanelAny
      {...rest}
      {...(mergedClassName !== undefined ? { className: mergedClassName } : undefined)}
    />
  );
}

// ---------------------------------------------------------------------------
// Typography-family primitives (with dotted palette color + system props + sx)
// ---------------------------------------------------------------------------

const TEXT_RESERVED = new Set(["color", "align"]);
const LABEL_RESERVED = new Set(["align"]);
const CAPTION_RESERVED = new Set(["color", "align"]);

export const Text = withMuiTypographySx(UI.Text, TEXT_RESERVED, "Text");
export type TextProps = ComponentPropsWithoutRef<typeof Text>;

export const Label = withMuiTypographySx(UI.Label, LABEL_RESERVED, "Label");
export type LabelProps = ComponentPropsWithoutRef<typeof Label>;

export const Caption = withMuiTypographySx(
  UI.Caption,
  CAPTION_RESERVED,
  "Caption"
);
export type CaptionProps = ComponentPropsWithoutRef<typeof Caption>;

export const TruncatedText = withMuiTypographySx(
  UI.TruncatedText,
  TEXT_RESERVED,
  "TruncatedText"
);
export type TruncatedTextProps = ComponentPropsWithoutRef<typeof TruncatedText>;

// ---------------------------------------------------------------------------
// Box-family layout & surface primitives (MUI system shorthand props + sx)
// ---------------------------------------------------------------------------

const FLEX_RESERVED = new Set(["gap", "padding"]);
const STACK_RESERVED = new Set(["padding"]);
const CONTAINER_RESERVED = new Set(["maxWidth", "padding"]);
const CARD_RESERVED = new Set(["padding"]);
const PANEL_RESERVED = new Set(["padding"]);
const SURFACE_RESERVED = new Set(["padding"]);
const SCROLL_AREA_RESERVED = new Set(["maxHeight", "maxWidth", "padding"]);
const OVERLAY_RESERVED = new Set(["zIndex"]);
const GAP_RESERVED = new Set(["gap"]);
const COLOR_RESERVED = new Set(["color"]);
const COLOR_SWATCH_RESERVED = new Set(["color", "borderRadius"]);
const TOOLBAR_RESERVED = new Set(["position"]);
const IMAGE_RESERVED = new Set(["width", "height", "borderRadius"]);
const SELECTABLE_LIST_ITEM_RESERVED = new Set(["paddingX", "paddingY", "gap"]);

export const Stack = withMuiSystemSx(UI.Stack, STACK_RESERVED, "Stack");
export type StackProps = ComponentPropsWithoutRef<typeof Stack>;

export const FlexRow = withMuiSystemSx(UI.FlexRow, FLEX_RESERVED, "FlexRow");
export type FlexRowProps = ComponentPropsWithoutRef<typeof FlexRow>;

export const FlexColumn = withMuiSystemSx(
  UI.FlexColumn,
  FLEX_RESERVED,
  "FlexColumn"
);
export type FlexColumnProps = ComponentPropsWithoutRef<typeof FlexColumn>;

export const Container = withMuiSystemSx(
  UI.Container,
  CONTAINER_RESERVED,
  "Container"
);
export type ContainerProps = ComponentPropsWithoutRef<typeof Container>;

export const Card = withMuiSystemSx(UI.Card, CARD_RESERVED, "Card");
export type CardProps = ComponentPropsWithoutRef<typeof Card>;

export const CardHeader = withMuiSystemSx(
  UI.CardHeader,
  undefined,
  "CardHeader"
);
export type CardHeaderProps = ComponentPropsWithoutRef<typeof CardHeader>;

export const CardBody = withMuiSystemSx(UI.CardBody, undefined, "CardBody");
export const CardActions = withMuiSystemSx(
  UI.CardActions,
  undefined,
  "CardActions"
);

export const StatCard = withMuiSystemSx(UI.StatCard, undefined, "StatCard");
export type StatCardProps = ComponentPropsWithoutRef<typeof StatCard>;

export const Panel = withMuiSystemSx(UI.Panel, PANEL_RESERVED, "Panel");
export type PanelProps = ComponentPropsWithoutRef<typeof Panel>;

export const PanelHeader = withMuiSystemSx(
  UI.PanelHeader,
  undefined,
  "PanelHeader"
);
export type PanelHeaderProps = ComponentPropsWithoutRef<typeof PanelHeader>;

export const Surface = withMuiSystemSx(UI.Surface, SURFACE_RESERVED, "Surface");
export type SurfaceProps = ComponentPropsWithoutRef<typeof Surface>;

export const ScrollArea = withMuiSystemSx(
  UI.ScrollArea,
  SCROLL_AREA_RESERVED,
  "ScrollArea"
);
export type ScrollAreaProps = ComponentPropsWithoutRef<typeof ScrollArea>;

export const Overlay = withMuiSystemSx(UI.Overlay, OVERLAY_RESERVED, "Overlay");
export type OverlayProps = ComponentPropsWithoutRef<typeof Overlay>;

export const FormField = withMuiSystemSx(UI.FormField, undefined, "FormField");
export type FormFieldProps = ComponentPropsWithoutRef<typeof FormField>;

export const FormSection = withMuiSystemSx(
  UI.FormSection,
  GAP_RESERVED,
  "FormSection"
);
export type FormSectionProps = ComponentPropsWithoutRef<typeof FormSection>;

export const FormGrid = withMuiSystemSx(UI.FormGrid, GAP_RESERVED, "FormGrid");
export type FormGridProps = ComponentPropsWithoutRef<typeof FormGrid>;

export const SectionHeader = withMuiSystemSx(
  UI.SectionHeader,
  undefined,
  "SectionHeader"
);
export type SectionHeaderProps = ComponentPropsWithoutRef<typeof SectionHeader>;

export const ShortcutHint = withMuiSystemSx(
  UI.ShortcutHint,
  undefined,
  "ShortcutHint"
);
export type ShortcutHintProps = ComponentPropsWithoutRef<typeof ShortcutHint>;

export const MediaLabel = withMuiSystemSx(
  UI.MediaLabel,
  undefined,
  "MediaLabel"
);
export type MediaLabelProps = ComponentPropsWithoutRef<typeof MediaLabel>;

export const TreeRow = withMuiSystemSx(UI.TreeRow, COLOR_RESERVED, "TreeRow");
export type TreeRowProps = ComponentPropsWithoutRef<typeof TreeRow>;

export const ColorSwatch = withMuiSystemSx(
  UI.ColorSwatch,
  COLOR_SWATCH_RESERVED,
  "ColorSwatch"
);
export type ColorSwatchProps = ComponentPropsWithoutRef<typeof ColorSwatch>;

export const FloatingToolbar = withMuiSystemSx(
  UI.FloatingToolbar,
  undefined,
  "FloatingToolbar"
);
export type FloatingToolbarProps = ComponentPropsWithoutRef<
  typeof FloatingToolbar
>;

export const StatusBar = withMuiSystemSx(UI.StatusBar, undefined, "StatusBar");
export type StatusBarProps = ComponentPropsWithoutRef<typeof StatusBar>;

export const StatusBarItem = withMuiSystemSx(
  UI.StatusBarItem,
  undefined,
  "StatusBarItem"
);
export type StatusBarItemProps = ComponentPropsWithoutRef<typeof StatusBarItem>;

export const Toolbar = withMuiSystemSx(
  UI.Toolbar,
  TOOLBAR_RESERVED,
  "Toolbar"
);
export type ToolbarProps = ComponentPropsWithoutRef<typeof Toolbar>;

export const ToolbarGroup = withMuiSystemSx(
  UI.ToolbarGroup,
  undefined,
  "ToolbarGroup"
);
export type ToolbarGroupProps = ComponentPropsWithoutRef<typeof ToolbarGroup>;

export const TabPanel = withMuiSystemSx(UI.TabPanel, undefined, "TabPanel");
export type TabPanelProps = ComponentPropsWithoutRef<typeof TabPanel>;

export const HoverActionGroup = withMuiSystemSx(
  UI.HoverActionGroup,
  GAP_RESERVED,
  "HoverActionGroup"
);
export type HoverActionGroupProps = ComponentPropsWithoutRef<
  typeof HoverActionGroup
>;

export const CollapsibleSection = withMuiSystemSx(
  UI.CollapsibleSection,
  undefined,
  "CollapsibleSection"
);
export type CollapsibleSectionProps = ComponentPropsWithoutRef<
  typeof CollapsibleSection
>;

export const ResponsiveImage = withMuiSystemSx(
  UI.ResponsiveImage,
  IMAGE_RESERVED,
  "ResponsiveImage"
);
export type ResponsiveImageProps = ComponentPropsWithoutRef<
  typeof ResponsiveImage
>;

export const SelectableListItem = withMuiSystemSx(
  UI.SelectableListItem,
  SELECTABLE_LIST_ITEM_RESERVED,
  "SelectableListItem"
);
export type SelectableListItemProps = ComponentPropsWithoutRef<
  typeof SelectableListItem
>;

export const StatusDot = withMuiSystemSx(
  UI.StatusDot,
  COLOR_RESERVED,
  "StatusDot"
);
export type StatusDotProps = ComponentPropsWithoutRef<typeof StatusDot>;

export const AutoGrid = withMuiSystemSx(UI.AutoGrid, GAP_RESERVED, "AutoGrid");
export type AutoGridProps = ComponentPropsWithoutRef<typeof AutoGrid>;

export const PageLayout = withMuiSystemSx(
  UI.PageLayout,
  undefined,
  "PageLayout"
);
export type PageLayoutProps = ComponentPropsWithoutRef<typeof PageLayout>;

export const PageHeader = withMuiSystemSx(
  UI.PageHeader,
  undefined,
  "PageHeader"
);
export type PageHeaderProps = ComponentPropsWithoutRef<typeof PageHeader>;

// ---------------------------------------------------------------------------
// Standard `sx`-capable wrappers for all remaining @nodetool-ai/ui primitives
// ---------------------------------------------------------------------------

export const NodeSlider = withMuiSx(UI.NodeSlider, "NodeSlider");
export type NodeSliderProps = ComponentPropsWithoutRef<typeof NodeSlider>;

export const Slider = withMuiSx(UI.Slider, "Slider");
export type SliderProps = ComponentPropsWithoutRef<typeof Slider>;

export const Knob = withMuiSx(UI.Knob, "Knob");
export type KnobProps = ComponentPropsWithoutRef<typeof Knob>;

export const Fader = withMuiSx(UI.Fader, "Fader");
export type FaderProps = ComponentPropsWithoutRef<typeof Fader>;

export const LevelMeter = withMuiSx(UI.LevelMeter, "LevelMeter");
export type LevelMeterProps = ComponentPropsWithoutRef<typeof LevelMeter>;

export const DialogActionButtons = withMuiSx(
  UI.DialogActionButtons,
  "DialogActionButtons"
);
export type DialogActionButtonsProps = ComponentPropsWithoutRef<
  typeof DialogActionButtons
>;

export const ToolbarIconButton = withMuiSx(
  UI.ToolbarIconButton,
  "ToolbarIconButton"
);
export type ToolbarIconButtonProps = ComponentPropsWithoutRef<
  typeof ToolbarIconButton
>;

export const AssistantToggle = withMuiSx(UI.AssistantToggle, "AssistantToggle");
export type AssistantToggleProps = ComponentPropsWithoutRef<
  typeof AssistantToggle
>;

export const ToolbarDivider = withMuiSx(UI.ToolbarDivider, "ToolbarDivider");

export const SaveState = withMuiSx(UI.SaveState, "SaveState");
export type SaveStateProps = ComponentPropsWithoutRef<typeof SaveState>;

export const DocumentBar = withMuiSx(UI.DocumentBar, "DocumentBar");
export type DocumentBarProps = ComponentPropsWithoutRef<typeof DocumentBar>;

export const SaveStatus = withMuiSx(UI.SaveStatus, "SaveStatus");
export type SaveStatusProps = ComponentPropsWithoutRef<typeof SaveStatus>;

export const NavButton = withMuiSx(UI.NavButton, "NavButton");
export type NavButtonProps = ComponentPropsWithoutRef<typeof NavButton>;

export const RailButton = withMuiSx(UI.RailButton, "RailButton");
export type RailButtonProps = ComponentPropsWithoutRef<typeof RailButton>;

export const CreateFab = withMuiSx(UI.CreateFab, "CreateFab");
export type CreateFabProps = ComponentPropsWithoutRef<typeof CreateFab>;

export const RunWorkflowButton = withMuiSx(
  UI.RunWorkflowButton,
  "RunWorkflowButton"
);
export type RunWorkflowButtonProps = ComponentPropsWithoutRef<
  typeof RunWorkflowButton
>;

export const ExpandCollapseButton = withMuiSx(
  UI.ExpandCollapseButton,
  "ExpandCollapseButton"
);
export type ExpandCollapseButtonProps = ComponentPropsWithoutRef<
  typeof ExpandCollapseButton
>;

export const RefreshButton = withMuiSx(UI.RefreshButton, "RefreshButton");
export type RefreshButtonProps = ComponentPropsWithoutRef<typeof RefreshButton>;

export const CopyButton = withMuiSx(UI.CopyButton, "CopyButton");
export type CopyButtonProps = ComponentPropsWithoutRef<typeof CopyButton>;

export const Code = withMuiSx(UI.Code, "Code");
export type CodeProps = ComponentPropsWithoutRef<typeof Code>;

export const CodeBlock = withMuiSx(UI.CodeBlock, "CodeBlock");
export type CodeBlockProps = ComponentPropsWithoutRef<typeof CodeBlock>;

export const LogView = withMuiSx(UI.LogView, "LogView");
export type LogViewProps = ComponentPropsWithoutRef<typeof LogView>;

export const CloseButton = withMuiSx(UI.CloseButton, "CloseButton");
export type CloseButtonProps = ComponentPropsWithoutRef<typeof CloseButton>;

export const DeleteButton = withMuiSx(UI.DeleteButton, "DeleteButton");
export type DeleteButtonProps = ComponentPropsWithoutRef<typeof DeleteButton>;

export const DownloadButton = withMuiSx(UI.DownloadButton, "DownloadButton");
export type DownloadButtonProps = ComponentPropsWithoutRef<
  typeof DownloadButton
>;

export const UploadButton = withMuiSx(UI.UploadButton, "UploadButton");
export type UploadButtonProps = ComponentPropsWithoutRef<typeof UploadButton>;

export const EditButton = withMuiSx(UI.EditButton, "EditButton");
export type EditButtonProps = ComponentPropsWithoutRef<typeof EditButton>;

export const ZoomControls = withMuiSx(UI.ZoomControls, "ZoomControls");
export type ZoomControlsProps = ComponentPropsWithoutRef<typeof ZoomControls>;

export const FavoriteButton = withMuiSx(UI.FavoriteButton, "FavoriteButton");
export type FavoriteButtonProps = ComponentPropsWithoutRef<
  typeof FavoriteButton
>;

export const EmptyState = withMuiSx(UI.EmptyState, "EmptyState");
export type EmptyStateProps = ComponentPropsWithoutRef<typeof EmptyState>;

export const LoadingSpinner = withMuiSx(UI.LoadingSpinner, "LoadingSpinner");
export type LoadingSpinnerProps = ComponentPropsWithoutRef<
  typeof LoadingSpinner
>;

export const ButtonSpinner = withMuiSx(UI.ButtonSpinner, "ButtonSpinner");
export type ButtonSpinnerProps = ComponentPropsWithoutRef<typeof ButtonSpinner>;

export const MagicGenerationFill = withMuiSx(
  UI.MagicGenerationFill,
  "MagicGenerationFill"
);
export type MagicGenerationFillProps = ComponentPropsWithoutRef<
  typeof MagicGenerationFill
>;

export const ShimmerText = withMuiSx(UI.ShimmerText, "ShimmerText");
export type ShimmerTextProps = ComponentPropsWithoutRef<typeof ShimmerText>;

export const ThinkingIndicator = withMuiSx(
  UI.ThinkingIndicator,
  "ThinkingIndicator"
);
export type ThinkingIndicatorProps = ComponentPropsWithoutRef<
  typeof ThinkingIndicator
>;

export const ProgressBar = withMuiSx(UI.ProgressBar, "ProgressBar");
export type ProgressBarProps = ComponentPropsWithoutRef<typeof ProgressBar>;

export const ExternalLink = withMuiSx(UI.ExternalLink, "ExternalLink");
export type ExternalLinkProps = ComponentPropsWithoutRef<typeof ExternalLink>;

export const StatusPill = withMuiSx(UI.StatusPill, "StatusPill");
export type StatusPillProps = ComponentPropsWithoutRef<typeof StatusPill>;

export const StatusIndicator = withMuiSx(UI.StatusIndicator, "StatusIndicator");
export type StatusIndicatorProps = ComponentPropsWithoutRef<
  typeof StatusIndicator
>;

export const HighlightText: MuiSxComponent<typeof UI.HighlightText> = withMuiSx(
  UI.HighlightText,
  "HighlightText"
);

export const TagInput = withMuiSx(UI.TagInput, "TagInput");
export type TagInputProps = ComponentPropsWithoutRef<typeof TagInput>;

export const AutocompleteTagInput = withMuiSx(
  UI.AutocompleteTagInput,
  "AutocompleteTagInput"
);
export type AutocompleteTagInputProps = ComponentPropsWithoutRef<
  typeof AutocompleteTagInput
>;

export const Breadcrumbs = withMuiSx(UI.Breadcrumbs, "Breadcrumbs");
export type BreadcrumbsProps = ComponentPropsWithoutRef<typeof Breadcrumbs>;

export const CountBadge = withMuiSx(UI.CountBadge, "CountBadge");
export type CountBadgeProps = ComponentPropsWithoutRef<typeof CountBadge>;

export const UndoRedoButtons = withMuiSx(UI.UndoRedoButtons, "UndoRedoButtons");
export type UndoRedoButtonsProps = ComponentPropsWithoutRef<
  typeof UndoRedoButtons
>;

export const MenuItemPrimitive = withMuiSx(
  UI.MenuItemPrimitive,
  "MenuItemPrimitive"
);
export type MenuItemPrimitiveProps = ComponentPropsWithoutRef<
  typeof MenuItemPrimitive
>;

export const HelpButton = withMuiSx(UI.HelpButton, "HelpButton");
export type HelpButtonProps = ComponentPropsWithoutRef<typeof HelpButton>;

export const DocsHelpLink = withMuiSx(UI.DocsHelpLink, "DocsHelpLink");
export type DocsHelpLinkProps = ComponentPropsWithoutRef<typeof DocsHelpLink>;

export const StateIconButton = withMuiSx(UI.StateIconButton, "StateIconButton");
export type StateIconButtonProps = ComponentPropsWithoutRef<
  typeof StateIconButton
>;

export const LabeledToggle = withMuiSx(UI.LabeledToggle, "LabeledToggle");
export type LabeledToggleProps = ComponentPropsWithoutRef<typeof LabeledToggle>;

export const CircularActionButton = withMuiSx(
  UI.CircularActionButton,
  "CircularActionButton"
);
export type CircularActionButtonProps = ComponentPropsWithoutRef<
  typeof CircularActionButton
>;

export const ActionButtonGroup = withMuiSx(
  UI.ActionButtonGroup,
  "ActionButtonGroup"
);
export type ActionButtonGroupProps = ComponentPropsWithoutRef<
  typeof ActionButtonGroup
>;

export const InspectorFieldRow: MuiSxComponent<typeof UI.InspectorFieldRow> =
  withMuiSx(UI.InspectorFieldRow, "InspectorFieldRow");

export const InspectorSelect = withMuiSx(UI.InspectorSelect, "InspectorSelect");
export type InspectorSelectProps = ComponentPropsWithoutRef<
  typeof InspectorSelect
>;

export const InspectorSectionTitle = withMuiSx(
  UI.InspectorSectionTitle,
  "InspectorSectionTitle"
);
export type InspectorSectionTitleProps = ComponentPropsWithoutRef<
  typeof InspectorSectionTitle
>;

export const InspectorSection = withMuiSx(
  UI.InspectorSection,
  "InspectorSection"
);
export type InspectorSectionProps = ComponentPropsWithoutRef<
  typeof InspectorSection
>;

export const InspectorToggleRow = withMuiSx(
  UI.InspectorToggleRow,
  "InspectorToggleRow"
);
export type InspectorToggleRowProps = ComponentPropsWithoutRef<
  typeof InspectorToggleRow
>;

export const InspectorStaticValue = withMuiSx(
  UI.InspectorStaticValue,
  "InspectorStaticValue"
);
export type InspectorStaticValueProps = ComponentPropsWithoutRef<
  typeof InspectorStaticValue
>;

export const BatchedColorInput = withMuiSx(
  UI.BatchedColorInput,
  "BatchedColorInput"
);
export type BatchedColorInputProps = ComponentPropsWithoutRef<
  typeof BatchedColorInput
>;

export const InspectorValueInput = withMuiSx(
  UI.InspectorValueInput,
  "InspectorValueInput"
);
export type InspectorValueInputProps = ComponentPropsWithoutRef<
  typeof InspectorValueInput
>;

export const NumberField = withMuiSx(UI.NumberField, "NumberField");
export type NumberFieldProps = ComponentPropsWithoutRef<typeof NumberField>;

export const NumericField = withMuiSx(UI.NumericField, "NumericField");
export type NumericFieldProps = ComponentPropsWithoutRef<typeof NumericField>;

export const ListPanelItem = withMuiSx(UI.ListPanelItem, "ListPanelItem");
export type ListPanelItemProps = ComponentPropsWithoutRef<typeof ListPanelItem>;

export const Divider = withMuiSx(UI.Divider, "Divider");
export type DividerProps = ComponentPropsWithoutRef<typeof Divider>;

export const Chip = withMuiSx(UI.Chip, "Chip");
export type ChipProps = ComponentPropsWithoutRef<typeof Chip>;

export const AlertBanner = withMuiSx(UI.AlertBanner, "AlertBanner");
export type AlertBannerProps = ComponentPropsWithoutRef<typeof AlertBanner>;

export const ConflictBanner = withMuiSx(UI.ConflictBanner, "ConflictBanner");
export type ConflictBannerProps = ComponentPropsWithoutRef<
  typeof ConflictBanner
>;

export const TabGroup = withMuiSx(UI.TabGroup, "TabGroup");
export type TabGroupProps = ComponentPropsWithoutRef<typeof TabGroup>;

export const FieldError = withMuiSx(UI.FieldError, "FieldError");
export type FieldErrorProps = ComponentPropsWithoutRef<typeof FieldError>;

export const CurveEditor = withMuiSx(UI.CurveEditor, "CurveEditor");
export type CurveEditorProps = ComponentPropsWithoutRef<typeof CurveEditor>;

export const GradientEditor = withMuiSx(UI.GradientEditor, "GradientEditor");
export type GradientEditorProps = ComponentPropsWithoutRef<
  typeof GradientEditor
>;

export const HoverVideoPreview = withMuiSx(
  UI.HoverVideoPreview,
  "HoverVideoPreview"
);
export type HoverVideoPreviewProps = ComponentPropsWithoutRef<
  typeof HoverVideoPreview
>;

export const Collapse = withMuiSx(UI.Collapse, "Collapse");
export type CollapseProps = ComponentPropsWithoutRef<typeof Collapse>;

export type ListGroupProps = UI.ListGroupProps & WithMuiSxProps;
const BaseListGroupAny = UI.ListGroup as unknown as AnyBaseComponent;

export const ListGroup = forwardRef<HTMLUListElement, ListGroupProps>(
  (props, ref) => {
    const { sx, className, ...rest } = props;
    const sxClass = useSxClassName(sx);
    const mergedClassName = joinClassNames(className, sxClass);
    return (
      <BaseListGroupAny
        {...rest}
        {...(mergedClassName !== undefined ? { className: mergedClassName } : undefined)}
        {...(ref !== null ? { ref } : undefined)}
      />
    );
  }
);
ListGroup.displayName = "ListGroup";

export type ListItemRowProps = UI.ListItemRowProps & {
  sx?: SxProps<Theme>;
  buttonSx?: SxProps<Theme>;
  textSx?: SxProps<Theme>;
};

const BaseListItemRowAny = UI.ListItemRow as unknown as AnyBaseComponent;

export const ListItemRow = forwardRef<HTMLLIElement, ListItemRowProps>(
  (props, ref) => {
    const {
      sx,
      buttonSx,
      textSx,
      className,
      buttonClassName,
      textClassName,
      ...rest
    } = props as ListItemRowProps & {
      buttonClassName?: string;
      textClassName?: string;
    };
    const sxClass = useSxClassName(sx);
    const buttonSxClass = useSxClassName(buttonSx);
    const textSxClass = useSxClassName(textSx);

    const mergedClassName = joinClassNames(className, sxClass);
    const mergedButtonClassName = joinClassNames(buttonClassName, buttonSxClass);
    const mergedTextClassName = joinClassNames(textClassName, textSxClass);

    return (
      <BaseListItemRowAny
        {...rest}
        {...(mergedClassName !== undefined ? { className: mergedClassName } : undefined)}
        {...(mergedButtonClassName !== undefined
          ? { buttonClassName: mergedButtonClassName }
          : undefined)}
        {...(mergedTextClassName !== undefined
          ? { textClassName: mergedTextClassName }
          : undefined)}
        {...(ref !== null ? { ref } : undefined)}
      />
    );
  }
);
ListItemRow.displayName = "ListItemRow";

export const TextLink = withMuiSx(UI.TextLink, "TextLink");
export type TextLinkProps = ComponentPropsWithoutRef<typeof TextLink>;

export const Skeleton = withMuiSx(UI.Skeleton, "Skeleton");
export type SkeletonProps = ComponentPropsWithoutRef<typeof Skeleton>;

export const MobileBottomSheet = withMuiSx(
  UI.MobileBottomSheet,
  "MobileBottomSheet"
);
export type MobileBottomSheetProps = ComponentPropsWithoutRef<
  typeof MobileBottomSheet
>;

export type CheckboxProps = Omit<UI.CheckboxProps, "labelProps"> & {
  sx?: SxProps<Theme>;
  slotProps?: {
    input?: Record<string, unknown>;
    [key: string]: unknown;
  };
  labelProps?: NonNullable<UI.CheckboxProps["labelProps"]> & {
    sx?: SxProps<Theme>;
  };
};

const BaseCheckboxAny = UI.Checkbox as unknown as AnyBaseComponent;

export const Checkbox = forwardRef<HTMLButtonElement, CheckboxProps>(
  (props, ref) => {
    const { sx, className, labelProps, slotProps, ...rest } = props;
    const sxClass = useSxClassName(sx);
    const labelSxClass = useSxClassName(labelProps?.sx);
    const mergedClassName = joinClassNames(className, sxClass);
    const inputAriaLabel =
      typeof slotProps?.input?.["aria-label"] === "string"
        ? (slotProps.input["aria-label"] as string)
        : undefined;
    let nextLabelProps: Record<string, unknown> | undefined;
    if (labelProps) {
      const { sx: _labelSx, className: labelClassName, ...labelRest } = labelProps;
      const mergedLabelClass = joinClassNames(labelClassName, labelSxClass);
      nextLabelProps = {
        ...labelRest,
        ...(mergedLabelClass !== undefined ? { className: mergedLabelClass } : undefined)
      };
    }
    return (
      <BaseCheckboxAny
        {...rest}
        {...(inputAriaLabel !== undefined && rest["aria-label"] === undefined
          ? { "aria-label": inputAriaLabel }
          : undefined)}
        {...(mergedClassName !== undefined ? { className: mergedClassName } : undefined)}
        {...(nextLabelProps !== undefined ? { labelProps: nextLabelProps } : undefined)}
        {...(ref !== null ? { ref } : undefined)}
      />
    );
  }
);
Checkbox.displayName = "Checkbox";

export const Radio = withMuiSx(UI.Radio, "Radio");
export type RadioProps = ComponentPropsWithoutRef<typeof Radio>;

export const RadioSet: MuiSxComponent<typeof UI.RadioSet> = withMuiSx(
  UI.RadioSet,
  "RadioSet"
);

export type DataTableProps = UI.DataTableProps & {
  sx?: SxProps<Theme>;
  containerSx?: SxProps<Theme>;
};

const BaseDataTableAny = UI.DataTable as unknown as AnyBaseComponent;

export const DataTable = forwardRef<HTMLTableElement, DataTableProps>(
  (props, ref) => {
    const { sx, containerSx, className, ...rest } = props;
    const sxClass = useSxClassName(sx);
    const containerSxClass = useSxClassName(containerSx);
    const existingContainerClass = (rest as { containerClassName?: string })
      .containerClassName;
    const mergedClassName = joinClassNames(className, sxClass);
    const mergedContainerClassName = joinClassNames(
      existingContainerClass,
      containerSxClass
    );
    return (
      <BaseDataTableAny
        {...rest}
        {...(mergedClassName !== undefined ? { className: mergedClassName } : undefined)}
        {...(mergedContainerClassName !== undefined
          ? { containerClassName: mergedContainerClassName }
          : undefined)}
        {...(ref !== null ? { ref } : undefined)}
      />
    );
  }
);
DataTable.displayName = "DataTable";

export const ButtonGroup = withMuiSx(UI.ButtonGroup, "ButtonGroup");
export type ButtonGroupProps = ComponentPropsWithoutRef<typeof ButtonGroup>;

export const ToggleGroup = withMuiSx(UI.ToggleGroup, "ToggleGroup");
export type ToggleGroupProps = ComponentPropsWithoutRef<typeof ToggleGroup>;

export const ToggleOption = withMuiSx(UI.ToggleOption, "ToggleOption");
export type ToggleOptionProps = ComponentPropsWithoutRef<typeof ToggleOption>;

export const LabeledSwitch = withMuiSx(UI.LabeledSwitch, "LabeledSwitch");
export type LabeledSwitchProps = ComponentPropsWithoutRef<typeof LabeledSwitch>;

export const SelectField = withMuiSx(UI.SelectField, "SelectField");
export type SelectFieldProps = ComponentPropsWithoutRef<typeof SelectField>;

export const SkipLinks = withMuiSx(UI.SkipLinks, "SkipLinks");

export const CheckerDropzone = withMuiSx(UI.CheckerDropzone, "CheckerDropzone");
export type CheckerDropzoneProps = ComponentPropsWithoutRef<
  typeof CheckerDropzone
>;

export const DropZone = withMuiSx(UI.DropZone, "DropZone");
export type DropZoneProps = ComponentPropsWithoutRef<typeof DropZone>;

export const DropZoneOverlay = withMuiSx(UI.DropZoneOverlay, "DropZoneOverlay");
export type DropZoneOverlayProps = ComponentPropsWithoutRef<
  typeof DropZoneOverlay
>;

export const VideoPlayer = withMuiSx(UI.VideoPlayer, "VideoPlayer");
export type VideoPlayerProps = ComponentPropsWithoutRef<typeof VideoPlayer>;

export const AudioPlayback = withMuiSx(UI.AudioPlayback, "AudioPlayback");
export type AudioPlaybackProps = ComponentPropsWithoutRef<typeof AudioPlayback>;

export const DynamicInputButton = withMuiSx(
  UI.DynamicInputButton,
  "DynamicInputButton"
);
export type DynamicInputButtonProps = ComponentPropsWithoutRef<
  typeof DynamicInputButton
>;

export const RunModelButton = withMuiSx(UI.RunModelButton, "RunModelButton");
export type RunModelButtonProps = ComponentPropsWithoutRef<
  typeof RunModelButton
>;

export const ConfirmDialog = withMuiSx(UI.ConfirmDialog, "ConfirmDialog");
export type ConfirmDialogProps = ComponentPropsWithoutRef<typeof ConfirmDialog>;

export type InlineEditableTextProps = UI.InlineEditableTextProps & {
  sx?: SxProps<Theme>;
  displaySx?: SxProps<Theme>;
};

const BaseInlineEditableTextAny =
  UI.InlineEditableText as unknown as AnyBaseComponent;

export const InlineEditableText = forwardRef<
  HTMLElement,
  InlineEditableTextProps
>((props, ref) => {
  const { sx, displaySx, className, ...rest } = props;
  const sxClass = useSxClassName(sx);
  const displaySxClass = useSxClassName(displaySx);
  const existingDisplayClass = (rest as { displayClassName?: string })
    .displayClassName;
  const mergedClassName = joinClassNames(className, sxClass);
  const mergedDisplayClassName = joinClassNames(
    existingDisplayClass,
    displaySxClass
  );
  return (
    <BaseInlineEditableTextAny
      {...rest}
      {...(mergedClassName !== undefined ? { className: mergedClassName } : undefined)}
      {...(mergedDisplayClassName !== undefined
        ? { displayClassName: mergedDisplayClassName }
        : undefined)}
      {...(ref !== null ? { ref } : undefined)}
    />
  );
});
InlineEditableText.displayName = "InlineEditableText";

export const ResizeHandle = withMuiSx(UI.ResizeHandle, "ResizeHandle");
export type ResizeHandleProps = ComponentPropsWithoutRef<typeof ResizeHandle>;

export const DockTabStrip = withMuiSx(UI.DockTabStrip, "DockTabStrip");
export type DockTabStripProps = ComponentPropsWithoutRef<typeof DockTabStrip>;

export const DockDropOverlay = withMuiSx(UI.DockDropOverlay, "DockDropOverlay");
export type DockDropOverlayProps = ComponentPropsWithoutRef<
  typeof DockDropOverlay
>;

export const ResizableDock = withMuiSx(UI.ResizableDock, "ResizableDock");
export type ResizableDockProps = ComponentPropsWithoutRef<typeof ResizableDock>;

export const MediaControlChip: MuiSxComponent<typeof UI.MediaControlChip> =
  withMuiSx(UI.MediaControlChip, "MediaControlChip");

export const MediaAspectRatioMenu: MuiSxComponent<
  typeof UI.MediaAspectRatioMenu
> = withMuiSx(UI.MediaAspectRatioMenu, "MediaAspectRatioMenu");

export const MediaOptionMenu: MuiSxComponent<typeof UI.MediaOptionMenu> =
  withMuiSx(UI.MediaOptionMenu, "MediaOptionMenu");

export const PresetCard = withMuiSx(UI.PresetCard, "PresetCard");
export type PresetCardProps = ComponentPropsWithoutRef<typeof PresetCard>;

export const PresetPicker = withMuiSx(UI.PresetPicker, "PresetPicker");
export type PresetPickerProps = ComponentPropsWithoutRef<typeof PresetPicker>;

// ---------------------------------------------------------------------------
// Editor UI primitives (re-exported by web/src/components/editor_ui/ and
// web/src/components/ui_primitives/)
// ---------------------------------------------------------------------------

export const EditorButton = withMuiSx(UI.EditorButton, "EditorButton");
export type EditorButtonProps = ComponentPropsWithoutRef<typeof EditorButton>;

export const EditorMenuItem = withMuiSx(UI.EditorMenuItem, "EditorMenuItem");
export type EditorMenuItemProps = ComponentPropsWithoutRef<
  typeof EditorMenuItem
>;

export const NodeSwitch = withMuiSx(UI.NodeSwitch, "NodeSwitch");
export type NodeSwitchProps = ComponentPropsWithoutRef<typeof NodeSwitch>;

export type NodeSelectProps = Omit<UI.NodeSelectProps, "onChange"> & {
  sx?: SxProps<Theme>;
  input?: React.ReactElement;
  onChange?: (
    event: SelectChangeEvent<unknown>,
    child?: React.ReactNode
  ) => void;
};

const BaseNodeSelectAny = UI.NodeSelect as unknown as AnyBaseComponent;

export const NodeSelect = forwardRef<HTMLDivElement, NodeSelectProps>(
  (props, ref) => {
    const { sx, className, input: _input, ...rest } = props;
    const sxClass = useSxClassName(sx);
    const mergedClassName = joinClassNames(className, sxClass);
    return (
      <BaseNodeSelectAny
        {...rest}
        {...(mergedClassName !== undefined ? { className: mergedClassName } : undefined)}
        {...(ref !== null ? { ref } : undefined)}
      />
    );
  }
);
NodeSelect.displayName = "NodeSelect";

export const NodeMenuItem = withMuiSx(UI.NodeMenuItem, "NodeMenuItem");
export type NodeMenuItemProps = ComponentPropsWithoutRef<typeof NodeMenuItem>;

export const EditorActivationCover = withMuiSx(
  BaseEditorActivationCover,
  "EditorActivationCover"
);
export type EditorActivationCoverProps = BaseEditorActivationCoverProps &
  WithMuiSxProps;

export const NodeTextPreview = withMuiSx(
  BaseNodeTextPreview,
  "NodeTextPreview"
);
export type NodeTextPreviewProps = BaseNodeTextPreviewProps & WithMuiSxProps;
