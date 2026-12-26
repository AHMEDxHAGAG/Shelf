import type { ComponentPropsWithRef } from "react";
import { cx } from "./cx";

const field = "min-w-0 rounded-lg border border-line bg-canvas px-3 text-sm text-ink placeholder:text-muted/75 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60";

export function Input({className, ...props}: ComponentPropsWithRef<"input">) {
  return <input {...props} className={cx(field, "min-h-10", className)} />;
}

export function Textarea({className, ...props}: ComponentPropsWithRef<"textarea">) {
  return <textarea {...props} className={cx(field, "py-2", className)} />;
}
