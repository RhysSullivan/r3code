import type { MessageToKeep } from "@t3tools/client-runtime/state/message-opening-keeper";
import { useEffect } from "react";

import { keepMessagesReady } from "../../state/threads.ts";

/** Keeps what a list's rows lead to on the device for as long as the list shows, newest first. */
export function useKeepMessagesReady(list: string, messages: ReadonlyArray<MessageToKeep>) {
  // As text, because lists are built anew on every change and their messages rarely differ.
  const listed = JSON.stringify(messages);
  useEffect(() => keepMessagesReady(list, JSON.parse(listed)), [list, listed]);
  useEffect(() => () => keepMessagesReady(list, null), [list]);
}
