import { SMALL_LOGO_PATH } from "@t3tools/shared/logo";
import type { SVGProps } from "react";

/** The logo without its tile, for icon sizes. */
export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="0 0 16 16" xmlns="http://www.w3.org/2000/svg">
      <path d={SMALL_LOGO_PATH} fill="currentColor" />
    </svg>
  );
}
