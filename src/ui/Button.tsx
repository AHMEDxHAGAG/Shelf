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
    "bg-accent text-surface border border-transparent shadow-[var(--shelf-shadow-sm),inset_0_1px_0_rgba(255,255,255,0.14)] hover:bg-accent-hover active:translate-y-[0.5px]",
  secondary:
    "bg-surface text-ink border border-line shadow-[var(--shelf-shadow-sm)] hover:border-ink/30 hover:bg-canvas/70",
  ghost:
    "bg-transparent text-ink border border-transparent hover:bg-ink/6",
  danger:
    "bg-danger text-danger-ink border border-transparent shadow-[var(--shelf-shadow-sm)] hover:bg-[var(--shelf-danger-hover)]",
};

const sizeClasses: Record<ButtonSize, string> = {
  sm: "min-h-10 min-w-10 px-3 py-1.5 text-sm",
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
        "inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg font-medium transition-all duration-150 reduce-motion focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-55",
        variantClasses[variant],
        sizeClasses[size],
        className,
      )}
      {...props}
    />
  );
}
