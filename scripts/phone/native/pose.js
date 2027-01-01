import { useSyncExternalStore } from "react";
/**
 * The sizes of an iPhone Duo as iOS 27.1 reports them; see lib/device-type.test.ts. What
 * is covered in the sideways size is read off a screenshot.
 */
let last;
export function pose() {
  const w = innerWidth,
    h = innerHeight;
  if (last?.w === w && last.h === h) return last;
  const duo = new URLSearchParams(location.search).get("device") !== "phone";
  // Narrow and tall is no size of the phone itself: a chat beside a list, under the upright phone's bar.
  const folded = w < 600 && h < w * 1.6,
    wide = w > h;
  last = !duo
    ? {
        w,
        h,
        duo,
        edge: "none",
        insets: {
          top: 59,
          bottom: 34,
          left: 0,
          right: 0,
        },
      }
    : folded
      ? {
          w,
          h,
          duo,
          edge: "right",
          insets: {
            top: 0,
            bottom: 34,
            left: 0,
            right: 84,
          },
        }
      : wide
        ? {
            w,
            h,
            duo,
            edge: "right",
            insets: {
              top: 0,
              bottom: 21,
              left: 0,
              right: 84,
            },
          }
        : {
            w,
            h,
            duo,
            edge: "none",
            insets: {
              top: 82,
              bottom: 34,
              left: 0,
              right: 0,
            },
          };
  return last;
}
const on = (l) => (addEventListener("resize", l), () => removeEventListener("resize", l));
export const usePose = () => useSyncExternalStore(on, pose);
