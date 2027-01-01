import { createContext } from "react";
import { pose } from "./pose";
/** What the native bars cover of the screen a view is on: `line` is where its top bar ends, in window points. */
export const Chrome = createContext({
  get top() {
    return pose().insets.top;
  },
  get bottom() {
    return pose().insets.bottom;
  },
  get left() {
    return pose().insets.left;
  },
  get right() {
    return pose().insets.right;
  },
  get line() {
    return pose().insets.top;
  },
});
/** The part of a frame that bars and insets cover, as UIKit's safe area reports it. */
export const covered = (r, line) => {
  const p = pose();
  const up = (n) => Math.max(0, Math.round(n));
  return {
    top: up(line - r.top),
    bottom: up(r.bottom - (p.h - p.insets.bottom)),
    left: up(p.insets.left - r.left),
    right: up(r.right - (p.w - p.insets.right)),
  };
};
