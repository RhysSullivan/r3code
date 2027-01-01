import { RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import type { ChatNotificationChange, NotificationCard } from "@t3tools/contracts/chatNotification";
import type {
  OrchestrationV2ThreadShell,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { Snooze } from "@t3tools/contracts/responsibility";
import { plainMarkdown } from "@t3tools/shared/messageSubject";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

const TEXT_CHARS = 280;

/**
 * What the user did with the row of a card. It says nothing about the card: that is answered in its
 * chat, by other means than this.
 */
export const CardState = Schema.Struct({
  requestId: RuntimeRequestId,
  settledAt: Schema.optionalKey(Schema.String),
  unsettledAt: Schema.optionalKey(Schema.String),
  snoozed: Schema.optionalKey(Snooze),
});
export type CardState = typeof CardState.Type;
export const CardStates = Schema.Array(CardState);

type CardItem = Extract<
  OrchestrationV2TurnItem,
  {
    readonly type:
      | "approval_request"
      | "user_input_request"
      | "secret_request"
      | "link_request"
      | "handoff_request";
  }
>;
export const CARD_ITEM_TYPES = [
  "approval_request",
  "user_input_request",
  "secret_request",
  "link_request",
  "handoff_request",
] as const satisfies ReadonlyArray<CardItem["type"]>;

const isCardItem = (item: OrchestrationV2TurnItem): item is CardItem =>
  CARD_ITEM_TYPES.some((type) => type === item.type);

const requestIdOf = (item: CardItem) => ("requestId" in item ? item.requestId : undefined);

const saysOf = (item: CardItem | undefined): string => {
  switch (item?.type) {
    case "approval_request":
      return item.reason ?? item.prompt ?? "";
    case "user_input_request":
      return item.questions.map(({ question }) => question).join(" ");
    case "secret_request":
      return [item.label, item.reason].filter(Boolean).join(": ");
    case "link_request":
      return item.reason;
    case "handoff_request":
      return "Move this chat to another machine?";
    case undefined:
      return "";
  }
};

/** The row of a chat's pending card. `items` are the cards its chat shows, oldest first. */
export function cardOf(
  shell: Pick<OrchestrationV2ThreadShell, "id" | "pendingRuntimeRequest">,
  items: ReadonlyArray<OrchestrationV2TurnItem>,
  states: ReadonlyArray<CardState>,
): NotificationCard | null {
  const request = shell.pendingRuntimeRequest;
  if (request === null) return null;
  const shown = items.filter(isCardItem);
  // Cards that are not a run's own have no request id. The latest of them is the one that waits.
  const item = shown.findLast((card) => requestIdOf(card) === request.id) ?? shown.at(-1);
  const text = plainMarkdown(saysOf(item)).replace(/\s+/gu, " ").trim();
  return {
    requestId: request.id,
    threadId: shell.id,
    itemId: item?.id ?? null,
    kind:
      request.userOnly === true
        ? "sign-in"
        : request.kind === "user_input"
          ? "question"
          : "approval",
    text: text.length > TEXT_CHARS ? `${text.slice(0, TEXT_CHARS).toWellFormed()}…` : text,
    updatedAt: DateTime.formatIso(request.createdAt),
    ...stateOf(states, request.id),
  };
}

/** What the user did with a row, as the row carries it. */
export const stateOf = (
  states: ReadonlyArray<CardState>,
  id: string,
): Pick<CardState, "settledAt" | "unsettledAt" | "snoozed"> => {
  const { requestId: _, ...state } = states.find(({ requestId }) => requestId === id) ?? {
    requestId: id,
  };
  return state;
};

/** The rows after the user did something with some. Those of cards that are gone are forgotten. */
export function changeCards(
  states: ReadonlyArray<CardState>,
  change: ChatNotificationChange,
  pending: ReadonlySet<string>,
  at: string,
): ReadonlyArray<CardState> {
  if (change.cards.length === 0) return states;
  const others = states.filter(
    ({ requestId }) => pending.has(requestId) && !change.cards.includes(requestId),
  );
  return [
    ...others,
    ...change.cards.flatMap((requestId): ReadonlyArray<CardState> => {
      if (!pending.has(requestId)) return [];
      const { settledAt, snoozed, ...rest } = states.find(
        (state) => state.requestId === requestId,
      ) ?? {
        requestId,
      };
      switch (change.type) {
        case "settle":
          return [{ ...rest, settledAt: at }];
        case "snooze":
          return [{ ...rest, snoozed: { until: change.until, at } }];
        case "unsettle":
          return [{ ...rest, unsettledAt: at }];
        case "restore":
          return [{ ...rest, ...(snoozed === undefined ? {} : { snoozed }) }];
        case "wake":
          return [{ ...rest, ...(settledAt === undefined ? {} : { settledAt }) }];
      }
    }),
  ];
}
