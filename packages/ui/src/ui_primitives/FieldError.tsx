/**
 * FieldError
 *
 * The validation message under a field: what is wrong with this value. The
 * same line `FormField` and `TextInput` draw for their `error`, for controls
 * that sit outside them (a schema row, a rename input, a key binding).
 *
 * A failed load or operation is not a field error. Use `ErrorBanner` for that.
 */

import React, { memo, type CSSProperties } from "react";
import { joinClassNames } from "./Box.js";

export interface FieldErrorProps {
  children: React.ReactNode;
  /** Announce the message when it appears, for errors raised by an edit. */
  alert?: boolean;
  id?: string;
  className?: string;
  style?: CSSProperties;
}

export const FieldError = memo(function FieldError({
  children,
  alert = false,
  id,
  className,
  style
}: FieldErrorProps) {
  return (
    <p
      id={id}
      role={alert ? "alert" : undefined}
      className={joinClassNames("nt-field-error", className)}
      style={style}
    >
      {children}
    </p>
  );
});
