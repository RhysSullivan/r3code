import { appAtomRegistry } from "../../rpc/atomRegistry";
import {
  type ActivityItem,
  type ActivityPlace,
  opens,
  rememberReply,
} from "@t3tools/client-runtime/activity";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import { useNavigate } from "@tanstack/react-router";

import { closeReply, placeReply } from "../../lib/placeReply";
import { buildThreadRouteParams } from "../../threadRoutes";
import { replyTo } from "../topicProjects/useOpenResponsibility";

/** Opens a message in its chat, with the user's answer tied to it, or what waits for them. */
export function useOpenActivity() {
  const navigate = useNavigate();
  return (item: ActivityItem, { chatRef }: ActivityPlace) => {
    closeReply();
    const opened = opens(item);
    if (opened.type === "run") {
      const { environmentId: env, id: run } = opened.run;
      void navigate({ to: "/workflows", search: { env, run } });
      return;
    }
    if (opened.type === "message") {
      const { message, known } = opened;
      rememberReply(appAtomRegistry, chatRef, item.group?.postId ?? message.id, item.originals);
      requestThreadMessageJump(scopedThreadKey(chatRef), message.id, { known });
      const quote = replyTo({
        by: "captain",
        threadRef: chatRef,
        messageId: message.id,
        text: message.text,
      });
      if (quote !== null) placeReply(chatRef, quote);
    }
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(chatRef),
    });
  };
}
