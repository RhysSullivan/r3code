import type { MessageToKeep } from "@t3tools/client-runtime/state/message-opening-keeper";
import { useEffect } from "react";

import { keepMessagesReady } from "../../state/threads";

/** Keeps what a list's rows lead to on the device for as long as the list shows, newest first. */
export function useKeepMessagesReady(list: string, messages: ReadonlyArray<MessageToKeep>) {
  // As text, because lists are built anew on every change and their messages rarely differ.
  const listed = JSON.stringify(messages);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands what the list shows to the store outside React that reads it ahead of time
  useEffect(() => keepMessagesReady(list, JSON.parse(listed)), [list, listed]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells that store the list has closed
  useEffect(() => () => keepMessagesReady(list, null), [list]);
}
