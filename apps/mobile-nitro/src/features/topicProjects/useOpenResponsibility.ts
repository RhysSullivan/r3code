import {
  createResponsibilityOpener,
  createVisits,
  type ResponsibilityReply,
} from "@t3tools/client-runtime/responsibility-list";
import { questionOf } from "@t3tools/client-runtime/state/question-of";
import type { SubagentThreadTarget } from "@t3tools/client-runtime/state/thread-subagents";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { useInspectorPane } from "../../navigation/splitView.ts";
import type { DetailRoutes } from "../../routes.ts";
import { closeReply } from "../../state/openReply.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { cancelThreadAnswer, requestThreadAnswer } from "../thread/threadAnswer.ts";
import { isSameThread, keepProjectListBeside } from "../../state/projectList.ts";
import { resumeProjectListSheet } from "./projectList.ts";

/**
 * Opens chats from a project's list so that the list stays: beside the chat where the window has a
 * column for it, else one step back.
 */
function useOpenFromList(hostRef: ScopedThreadRef, isInspector: boolean) {
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const pane = useInspectorPane();
  const isBeside = isInspector && pane?.presentedInSheet !== true;
  /** Runs once nothing of the list covers the chats any more. */
  const uncovered = (run: () => void) => {
    if (isInspector && pane?.presentedInSheet) pane.closeAndRun(run);
    else run();
  };

  /** Leaves what the list led to before, so going back always ends at its project's chat. */
  const openChat = ({ environmentId, threadId }: ScopedThreadRef) => {
    const ref = { environmentId, threadId };
    const { routes, index } = navigation.getState();
    // The list is a page of its own over the chat unless it is an inspector.
    const top = isInspector ? index : index - 1;
    const shows = (at: number, target: ScopedThreadRef) => {
      const route = routes[at];
      return (
        route?.name === "Thread" && isSameThread(route.params as DetailRoutes["Thread"], target)
      );
    };
    keepProjectListBeside(hostRef, ref);
    uncovered(() => {
      const covering = isInspector ? 0 : 1;
      if (shows(top, ref)) {
        if (covering > 0) navigation.goBack();
        return;
      }
      if (shows(top - 1, ref)) {
        navigation.pop(covering + 1);
        return;
      }
      const params = {
        ...ref,
        title: appAtomRegistry.get(environmentThreadShells.quietThreadShellAtom(ref))?.title ?? "",
        subtitle: "",
      };
      const host = routes.findLast((_, at) => at <= top && shows(at, hostRef));
      if (covering > 0 && host !== undefined) resumeProjectListSheet(host.key);
      if (shows(top, hostRef)) {
        if (covering > 0) navigation.replace("Thread", params);
        else navigation.push("Thread", params);
        return;
      }
      if (covering > 0) navigation.goBack();
      navigation.replace("Thread", params);
    });
  };

  const openThread = (target: SubagentThreadTarget, title: string | null = null) => {
    const { linked } = target;
    if (linked === undefined) {
      openChat(target);
      return;
    }
    // Only readable through another machine, which is a sheet over the chat.
    uncovered(() =>
      navigation.push("LinkedThread", {
        viaEnvironmentId: linked.viaEnvironmentId,
        environmentId: target.environmentId,
        threadId: target.threadId,
        label: linked.label,
        ...(title === null ? {} : { title }),
      }),
    );
  };
  return { openThread, openChat, isBeside };
}

const reply: ResponsibilityReply = {
  close: closeReply,
  request: (threadKey, place, options) =>
    requestThreadAnswer(threadKey, place && questionOf(place), options),
  cancel: cancelThreadAnswer,
};

/** Takes the user to where an entry can be acted on or looked at. */
export function useOpenResponsibility(hostRef: ScopedThreadRef, isInspector: boolean) {
  const m = useMessages();
  const { openThread, openChat, isBeside } = useOpenFromList(hostRef, isInspector);
  const [beginVisit] = useState(createVisits);
  // Kept for the rows, which then say where they lead instead.
  const [missing, setMissing] = useState<ReadonlySet<string>>(new Set());
  const { open, openPlace } = createResponsibilityOpener({
    m,
    isBeside,
    openThread,
    // The chat reads what it is asked for as it opens, so that comes first.
    openChat: (threadRef, then) => {
      then(undefined);
      openChat(threadRef);
    },
    reply,
    beginVisit,
    missing,
    setMissing,
  });
  return { missing, open, openPlace, openThread };
}
