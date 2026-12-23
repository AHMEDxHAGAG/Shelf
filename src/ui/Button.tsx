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
    "bg-accent text-surface border border-transparent shadow-[0_1px_2px_rgba(24,42,32,0.18),inset_0_1px_0_rgba(255,255,255,0.14)] hover:bg-[#193b2b] active:translate-y-[0.5px]",
  secondary:
    "bg-surface text-ink border border-line shadow-[0_1px_2px_rgba(34,37,29,0.04)] hover:border-ink/30 hover:bg-canvas/70",
  ghost:
    "bg-transparent text-ink border border-transparent hover:bg-ink/6",
  danger:
    "bg-[#a23225] text-[#fff9f5] border border-transparent shadow-[0_1px_2px_rgba(120,24,16,0.18)] hover:bg-[#8d2a1f]",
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
