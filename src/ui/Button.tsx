import type { ComponentPropsWithRef } from "react";
import { cx } from "./cx";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

export interface ButtonProps extends ComponentPropsWithRef<"button"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

const variantClasses: Record<ButtonVariant, string> = {
  primary:
    "bg-accent text-surface border border-transparent hover:opacity-90 dark:text-[#231b16]",
  secondary:
    "bg-surface text-ink border border-line hover:border-ink/40 hover:bg-canvas/70",
  ghost:
    "bg-transparent text-ink border border-transparent hover:bg-ink/8",
  danger:
    "bg-[#a23225] text-[#fff9f5] border border-transparent hover:opacity-90 dark:bg-[#d9695b] dark:text-[#231b16]",
};

const sizeClasses: Record<ButtonSize, string> = {
  sm: "min-h-11 sm:min-h-9 px-3 py-1.5 text-sm",
  md: "min-h-11 px-4 py-2 text-sm",
  lg: "min-h-12 px-5 py-2.5 text-base",
};

export function Button({
  variant = "secondary",
  size = "md",
  type = "button",
  className,
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      className={cx(
        "inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg font-medium transition-colors reduce-motion focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-55",
        variantClasses[variant],
        sizeClasses[size],
        className,
      )}
      {...props}
    />
  );
}
