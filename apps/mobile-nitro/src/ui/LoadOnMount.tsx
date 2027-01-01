import { type ReactNode, useEffect } from "react";

/**
 * Loads the next page when a lazy page's native List mounts this block, which it does as the block
 * nears the viewport. Give it a new key per page. Its children stay for a page that failed.
 */
export function LoadOnMount(props: { readonly onLoad: () => void; readonly children: ReactNode }) {
  useEffect(() => {
    props.onLoad();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- once per mounted block, not per render
  }, []);
  return props.children;
}
