import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import { isClosedResponsibility, type Responsibility } from "@t3tools/contracts/responsibility";
import { topicProjectsUnder } from "@t3tools/shared/topicProjectGraph";
import * as Effect from "effect/Effect";

import { quietCaptainMessage, RESPONSIBILITIES_LIST_TOOL } from "../orchestration-v2/captain.ts";
import type { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { readGraph } from "./topicProjectNesting.ts";
import { readChat, STATUS_WORDS, type ThreadReads } from "./TopicProjectResponsibilities.ts";
import * as TopicProjectStore from "./TopicProjectStore.ts";

/** Entries named for one project before "and more". */
const NAMED = 5;

/** What a captain hears once about the projects under its own. */
const UNDER_INTRO = `The projects under this one. Each has a captain that runs its work, and the user talks with them directly: do not approve, repeat or chase it. Hand work to the project it belongs to with \`t3_thread_send\` to its main chat, quoting what the user wrote, and put their message in \`noAction\`: the entry lives in that project's list, not here too. The user's list here already shows all of theirs. \`${RESPONSIBILITIES_LIST_TOOL}\` with \`project\` reads a whole list; projects on other machines need \`environmentId\` too. Your messages never count as the user's answer or approval.`;
const LINKED_INTRO =
  "Entries of other projects that also show here because they touch this one. Their own captains run them.";

/** One line per project under this one and per entry from elsewhere, by a stable key. */
export type TopicProjectOverview = ReadonlyMap<string, string>;

const quote = (text: string) => JSON.stringify(text);

const describeProject = (
  { slug, name, coordinatorThreadId }: TopicProjectStore.TopicProjectRecord,
  entries: ReadonlyArray<Responsibility>,
) => {
  const open = entries.filter((entry) => !isClosedResponsibility(entry));
  const waiting = open.filter(({ status }) => status === "not_picked_up");
  const more = waiting.length - NAMED;
  return [
    `- ${quote(name)} (\`${slug}\`${coordinatorThreadId === null ? ", no main chat yet" : `, main chat \`${coordinatorThreadId}\``}): ${open.length === 0 ? "nothing open" : `${open.length} open`}`,
    ...(waiting.length === 0
      ? []
      : [
          `missed by its captain: ${waiting
            .slice(0, NAMED)
            .map(({ id, title }) => `${id} ${quote(title)}`)
            .join(", ")}${more > 0 ? ` and ${more} more` : ""}`,
        ]),
  ].join("; ");
};

/** What a project's captain sees of the projects under it, and of entries elsewhere that touch it. */
export const readOverview = Effect.fn("topicProjectOverview.read")(function* (
  slug: string,
): Effect.fn.Return<
  TopicProjectOverview,
  TopicProjectStore.TopicProjectStorageError,
  TopicProjectStore.TopicProjectStore
> {
  const store = yield* TopicProjectStore.TopicProjectStore;
  const { graph } = yield* readGraph;
  const under = new Set(topicProjectsUnder(graph, slug));
  const lists = yield* Effect.forEach(
    (yield* store.records).filter((record) => record.slug !== slug),
    (record) =>
      store.responsibilities(record.slug).pipe(
        Effect.map(({ entries }) => ({ record, entries })),
        // A damaged list must not hide the others.
        Effect.orElseSucceed(() => ({ record, entries: [] })),
      ),
    { concurrency: 4 },
  );
  const projects = lists.flatMap(({ record, entries }) =>
    under.has(record.slug)
      ? [[`project:${record.slug}`, describeProject(record, entries)] as const]
      : [],
  );
  const linked = lists.flatMap(({ record, entries }) =>
    under.has(record.slug)
      ? []
      : entries.flatMap((entry) =>
          isClosedResponsibility(entry) || entry.alsoIn?.includes(slug) !== true
            ? []
            : [
                [
                  `entry:${record.slug}:${entry.id}`,
                  `- ${entry.id} of ${quote(record.name)} (\`${record.slug}\`) [${STATUS_WORDS[entry.status]}]: ${quote(entry.title)}`,
                ] as const,
              ],
        ),
  );
  return new Map([
    ...(projects.length === 0 ? [] : [["about:under", UNDER_INTRO] as const, ...projects]),
    ...(linked.length === 0 ? [] : [["about:linked", LINKED_INTRO] as const, ...linked]),
  ]);
});

/**
 * Asks each captain that shows under another project and never kept a list to fill it from its
 * chat, so the list above is complete. The command's id makes that once for each main chat.
 */
export const fillEmptyLists = Effect.fn("topicProjectOverview.fillEmptyLists")(function* <E>(
  threads: ThreadReads<E> & Pick<ThreadManagementService["Service"], "dispatch">,
) {
  const store = yield* TopicProjectStore.TopicProjectStore;
  const { graph } = yield* readGraph;
  for (const { slug, coordinatorThreadId: threadId } of yield* store.records) {
    if (threadId === null || !graph.parents.get(slug)?.size) continue;
    yield* Effect.gen(function* () {
      if ((yield* store.responsibilities(slug)).nextId > 1) return;
      const chat = yield* threads.getThreadShell(threadId);
      if (chat?.captain == null || chat.archivedAt !== null || chat.deletedAt !== null) return;
      const { messages } = yield* readChat(threads, threadId);
      if (messages.every(({ pending }) => pending)) return;
      yield* threads.dispatch(
        quietCaptainMessage(
          {
            commandId: CommandId.make(`server:responsibilities-fill:${threadId}`),
            threadId,
            messageId: MessageId.make(`message:responsibilities-fill:${threadId}`),
          },
          {
            summary: "Asked for the project's list",
            text: `This project's list of responsibilities is empty, and the user now looks at every project's list in one place. Fill it from this chat: page through \`${RESPONSIBILITIES_LIST_TOOL}\` with \`messages: true\` from the oldest, then add what is still open, with where it stands and what handles it. Leave out what was finished, dropped or replaced. Start no work for this and do not message the user.`,
          },
        ),
      );
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not ask a captain to fill its project's list", { slug, cause }),
      ),
    );
  }
});
