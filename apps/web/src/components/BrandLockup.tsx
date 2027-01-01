import { LOGO_GREEN, LOGO_NAME_PATH, SMALL_LOGO_PATH } from "@t3tools/shared/logo";

import { cn } from "../lib/utils";

/** The app's icon beside its name in the logo's letters. The icon is as tall as the font size. */
export function BrandLockup({ className }: { readonly className?: string }) {
  return (
    <span
      role="img"
      aria-label="T3 Code"
      className={cn("inline-flex items-center gap-1.5 text-foreground", className)}
    >
      <svg viewBox="0 0 16 16" className="size-[1em] shrink-0 text-white" aria-hidden>
        <rect width="16" height="16" rx="3.6" fill={LOGO_GREEN} />
        <path d={SMALL_LOGO_PATH} fill="currentColor" />
      </svg>
      <svg viewBox="0 0 194.935 49" className="h-[0.78em] w-auto shrink-0" aria-hidden>
        <path d={LOGO_NAME_PATH} fill="currentColor" />
      </svg>
    </span>
  );
}
