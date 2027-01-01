import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { WorkDoneId } from "@t3tools/contracts/workDone";
import {
  NOTIFICATION_TITLE_RULE,
  plainTitle,
  titleProblem,
} from "@t3tools/shared/notificationTitle";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as ChatNotificationStore from "../../../topicProjects/ChatNotificationStore.ts";
import {
  announce,
  openIn,
  saidAlready,
  sameAgain,
  staysSettled,
} from "../../../topicProjects/workDone.ts";
import * as LinkedMentions from "../../../peer/LinkedMentions.ts";
import type { threadHome } from "../../../peer/threadHome.ts";
import { loadCaller } from "../../threadAccess.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { tellUserForLinkedWorker } from "../group/handlers.ts";
import type { ChatMentionInput } from "./tools.ts";

const notSent = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: `Not sent: ${message}` });

/** What T3 Code says instead of bringing back what looks like something the user is done with. */
export const SAME_AGAIN =
  "the user already dealt with the one of that `id`, under this same title. Say in the `title` what is new, or leave it.";
const NO_SUCH_NOTIFICATION =
  "this chat has no such open notification. For a new one leave out `id` and `withdraw`.";
export const resolvedNote = (id: string) =>
  `The user already dealt with ${id}, so this only updates it: they see it in this chat. T3 Code brings it back only if this message plainly tells them to do something. Send anything else they must do or decide as a new one, without \`id\`.`;

/** What takes a notification away needs none. */
export const requireTitle = (
  { title, withdraw }: Pick<ChatMentionInput, "title" | "withdraw">,
  from: string,
) => {
  const problem = withdraw === true ? undefined : titleProblem(title, from);
  return problem === undefined
    ? Effect.void
    : notSent(
        `${problem}. ${NOTIFICATION_TITLE_RULE} Send it again with \`"mention": {"title": "…"}\`.`,
      );
};

/**
 * Puts a message of a chat into the user's Notifications, also of one that works for another agent.
 * Says what the agent must know.
 */
export const fileChatMention = Effect.fn("MessageToolkit.fileChatMention")(function* (
  text: string,
  mention: ChatMentionInput,
) {
  const { caller } = yield* loadCaller();
  if (caller === undefined) {
    return yield* notSent("only an agent in a chat can notify the user. Leave out `mention`.");
  }
  yield* requireTitle(mention, caller.title);
  const store = yield* ChatNotificationStore.ChatNotificationStore;
  const now = DateTime.formatIso(yield* DateTime.now);
  const threadId = caller.id;
  const { waits, isProblem, isWithdrawn } = {
    waits: mention.wait === true && mention.withdraw !== true,
    isProblem: mention.problem === true && mention.withdraw !== true,
    isWithdrawn: mention.withdraw === true,
  };
  const filed = yield* store.changeSent((state): readonly [typeof state, Filed] => {
    const own = state.entries.filter((entry) => entry.threadId === threadId);
    if (mention.id !== undefined && !own.some(({ id }) => id === mention.id)) {
      return [state, { type: "unknown" }];
    }
    const title = plainTitle(mention.title);
    const repeats =
      mention.id === undefined && !waits && !isProblem && !isWithdrawn
        ? saidAlready(own, title)
        : undefined;
    // A chat waits for one thing at a time, and one problem is one row.
    const known =
      mention.id ??
      repeats?.id ??
      openIn(own, (entry) =>
        isWithdrawn || waits ? entry.waits === true : isProblem && entry.isProblem === true,
      )?.id;
    if (isWithdrawn && known === undefined) return [state, { type: "unknown" }];
    const news = {
      id: known,
      threadId,
      text,
      title: title || undefined,
      isInProgress: false,
      waits,
      isProblem,
      isWithdrawn,
    };
    if (sameAgain(state, news) !== undefined) return [state, { type: "again" }];
    const announced = announce(state, news, now);
    return announced === undefined
      ? [state, { type: "unknown" }]
      : [
          announced.state,
          {
            type: "filed",
            id: announced.id,
            isResolved: staysSettled(announced.state, announced.id),
            isRepeat: repeats !== undefined,
          },
        ];
  });
  switch (filed.type) {
    case "unknown":
      return yield* notSent(NO_SUCH_NOTIFICATION);
    case "again":
      return yield* notSent(SAME_AGAIN);
    case "filed":
      return {
        id: filed.id,
        note: `${filed.isRepeat ? `You already sent one under this title, so this one took its place: they see one entry, with your newest words. If it is about something else, send it again with a title that says what is new. ` : ""}${filed.isResolved ? resolvedNote(filed.id) : `It is ${filed.id} in their Notifications: send anything newer about it with that \`id\`.`}${
          waits
            ? " End your turn now. You are woken with their reply, or once they settled it. If you no longer need them, withdraw it."
            : ""
        }`,
      };
  }
});

const REPORT_INSTEAD = "Put what the user must know at the top of your report instead.";

/**
 * The same for a thread here that works for one in a linked environment, whose user reads their
 * Notifications there. That environment collects it, because this one may have no link to it.
 */
export const sendMentionHome = Effect.fn("MessageToolkit.sendMentionHome")(function* (
  text: string,
  mention: ChatMentionInput,
  home: NonNullable<Effect.Success<ReturnType<typeof threadHome>>>,
) {
  const { caller } = yield* loadCaller();
  if (caller === undefined) {
    return yield* notSent("only an agent in a chat can notify the user. Leave out `mention`.");
  }
  yield* requireTitle(mention, caller.title);
  const withdraws = mention.withdraw === true;
  const waits = mention.wait === true && !withdraws;
  const title = plainTitle(mention.title);
  const mentions = yield* LinkedMentions.LinkedMentions;
  const sent = yield* mentions.send({
    home: home.environmentId,
    worksFor: home.threadId,
    task: home.task.id,
    ...(home.task.linkSession === undefined ? {} : { linkSession: home.task.linkSession }),
    sender: { threadId: caller.id, title: caller.title },
    text,
    ...(title === "" ? {} : { title }),
    ...(waits ? { waits } : {}),
    ...(withdraws ? { withdraws } : {}),
    ...(mention.problem === true && !withdraws ? { isProblem: true as const } : {}),
    entry: mention.id,
  });
  const ending = waits
    ? " End your turn now. You are woken with their reply, or once they settled it. If you no longer need them, withdraw it."
    : "";
  switch (sent.type) {
    case "unknown":
      return yield* notSent(NO_SUCH_NOTIFICATION);
    case "full":
      return yield* notSent(
        `the machine the user reads their Notifications on has not taken earlier ones for a long time. ${REPORT_INSTEAD}`,
      );
    case "never-sent":
      return "Taken back. It had not reached the user's Notifications yet, and will not.";
    case "waiting":
      if (sent.isTaken === true) {
        return `Not confirmed yet: this may have reached the user's Notifications as ${sent.entry}, but the machine they read them on has not said so. T3 Code tries again by itself until it does, and delivers it only once, so do not send it again. In your report, say that it is not confirmed.${ending}`;
      }
      return `Not in the user's Notifications yet. It waits as ${sent.entry}, because the machine they read them on did not take it so far. T3 Code delivers it once that one can, by itself and only once, so do not send it again. In your report, say that it still waits, not that they were told.${ending}`;
    case "settled": {
      const { entry, outcome } = sent;
      if (outcome.type === "refused") {
        return yield* notSent(`${outcome.reason} ${REPORT_INSTEAD}`);
      }
      if (withdraws) return "It is out of the user's Notifications.";
      return `Delivered to the user. Don't repeat it. ${
        outcome.isResolved === true
          ? resolvedNote(entry)
          : `It is ${entry} in their Notifications: send anything newer about it with that \`id\`. What they answer reaches you as a message, and you answer with \`send_to_user\` and \`mention\`.`
      }${ending}`;
    }
  }
});

/** The same for a thread of a linked environment that works for one here. */
export const fileLinkedMention = Effect.fn("MessageToolkit.fileLinkedMention")(function* (
  text: string,
  mention: ChatMentionInput,
): Effect.fn.Return<
  { readonly id?: WorkDoneId; readonly note: string },
  OrchestratorMcpFailure,
  Effect.Services<ReturnType<typeof tellUserForLinkedWorker>>
> {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  yield* requireTitle(mention, scope.client?.senderThread?.title ?? "");
  const isWithdrawn = mention.withdraw === true;
  const waits = mention.wait === true && !isWithdrawn;
  const { group } = yield* tellUserForLinkedWorker(text, {
    title: plainTitle(mention.title) || undefined,
    waits,
    withdraws: isWithdrawn,
    isProblem: mention.problem === true && !isWithdrawn,
  }).pipe(
    Effect.mapError(({ message }) =>
      notSent(`${message} Put what the user must know at the top of your report instead.`),
    ),
  );
  return {
    note: isWithdrawn
      ? "It is out of their Notifications."
      : `It is in their Notifications, and in the group chat ${group}, which is where they answer you: their words there reach you as a message, and you answer with \`t3_group_post\`.${waits ? " End your turn now. You are woken with their reply, or once they settled it. If you no longer need them, withdraw it." : ""}`,
  };
});

type Filed =
  | {
      readonly type: "filed";
      readonly id: WorkDoneId;
      readonly isResolved: boolean;
      /** It took the place of one under the same title. */
      readonly isRepeat: boolean;
    }
  | { readonly type: "again" }
  | { readonly type: "unknown" };
