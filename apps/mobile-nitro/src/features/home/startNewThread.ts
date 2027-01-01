import { openNewChatWithDraft } from "../../navigation/rootNavigation.ts";
import { beginNewChat } from "../../state/newChat.ts";

export function startNewThread(): void {
  beginNewChat();
  openNewChatWithDraft();
}
