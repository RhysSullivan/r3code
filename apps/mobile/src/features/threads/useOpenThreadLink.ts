import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react-native";

import { useLinkedEnvironmentNameReader } from "../../state/peerLinks";
import { environmentPresentations } from "../../state/presentation";
import { threadLinkOpensReadOnly } from "./threadLinkOpen";
import { useOpenLinkedThread, useOpenLinkedThreadRead } from "./useOpenLinkedThread";
import { useSourceRegistry } from "../../native/useSourceRegistry";

/**
 * Opens a thread that a link or chip in `viaEnvironmentId` points at: in place when this app is
 * connected to its environment, else read-only through `viaEnvironmentId`'s link to it.
 */
export function useOpenThreadLink(viaEnvironmentId: EnvironmentId | null) {
  const gt = useGT();
  const registry = useSourceRegistry();
  const openThread = useOpenLinkedThread();
  const openLinkedRead = useOpenLinkedThreadRead();
  const linkedName = useLinkedEnvironmentNameReader(viaEnvironmentId);
  return (thread: ScopedThreadRef, title: string | null = null) => {
    const label = linkedName(thread.environmentId);
    const own = registry.get(environmentPresentations.presentationAtom(thread.environmentId));
    if (
      viaEnvironmentId !== null &&
      threadLinkOpensReadOnly({
        environmentId: thread.environmentId,
        viaEnvironmentId,
        linkedName: label,
        own,
      })
    ) {
      openLinkedRead(thread, { viaEnvironmentId, label: label ?? gt`a linked environment` }, title);
      return;
    }
    openThread({
      environmentId: String(thread.environmentId),
      threadId: String(thread.threadId),
    });
  };
}
