import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { MessageId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import * as ConfigProvider from "effect/ConfigProvider";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import {
  type AgentGroup,
  settledGroupWaits,
  withAnswered,
  withMentionChange,
  withPost,
} from "../agentGroups/agentGroups.ts";
import * as AgentGroupStore from "../agentGroups/AgentGroupStore.ts";
import * as ServerConfig from "../config.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ChatNotificationStore from "./ChatNotificationStore.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";
import { makeQuestionKeeper } from "./QuestionReactor.ts";
import * as TopicProjectStore from "./TopicProjectStore.ts";
import {
  addMessage,
  announce,
  changeActivity,
  settledWaits,
  type WorkDoneNews,
  type WorkDoneState,
  workDonePage,
} from "./workDone.ts";

const layer = Layer.mergeAll(
  TopicProjectStore.layer,
  ChatNotificationStore.layer,
  AgentGroupStore.layer,
).pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-questions-" })),
  Layer.provideMerge(ServerSettings.layerTest({ agentGroupsEnabled: true })),
  Layer.provideMerge(NodeServices.layer),
  Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))),
);

const time = (minute: number) => Date.UTC(2026, 11, 29, 18, minute);
const at = (minute: number) => DateTime.formatIso(DateTime.makeUnsafe(time(minute)));
const TICKET = "Can I send the support ticket in your name?";
const captain = ThreadId.make("captain");

/** Every place that can ask the user something, and what of it stands open in Notifications. */
const setup = Effect.gen(function* () {
  const projects = yield* TopicProjectStore.TopicProjectStore;
  const chats = yield* ChatNotificationStore.ChatNotificationStore;
  const groups = yield* AgentGroupStore.AgentGroupStore;
  /** The questions the small model was asked about. It finds those the same that name a ticket. */
  const compared = new Array<string>();
  const makeKeeper = makeQuestionKeeper.pipe(
    Effect.provideService(ProjectionStore.ProjectionStoreV2, {
      getThread: () => Effect.succeed({ modelSelection: { instanceId: "codex", model: "small" } }),
    } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
  );
  const { keep, compare: compareAll } = yield* makeKeeper;
  for (const [name, coordinatorThreadId] of [
    ["Setup", captain],
    ["Other", ThreadId.make("other-captain")],
  ] as const) {
    const { slug } = yield* projects.create({ name });
    yield* projects.update(slug, { coordinatorThreadId });
  }
  yield* keep;
  const asking = <A, E, R>(ask: Effect.Effect<A, E, R>) =>
    Effect.provideService(ask, TextGenerators.TextGenerators, {
      runner: () =>
        Effect.succeed((request) => {
          compared.push(request.prompt);
          const [older = "", newest = ""] = request.prompt.split("The new question:");
          const same = [...older.matchAll(/^\[Question (\d+)\] (.*)$/gmu)].flatMap(
            ([, number, text = ""]) =>
              text.includes("ticket") && newest.includes("ticket") ? [Number(number)] : [],
          );
          return TextGenerationOperations.decodeJsonReply(
            request,
            "test",
            JSON.stringify({ same }),
          );
        }),
      listModels: () => Effect.die("Unexpected model search"),
    });
  const compare = asking(compareAll).pipe(Effect.andThen(keep));
  /** The server starts again, and knows only what was saved. */
  const restart = Effect.flatMap(makeKeeper, (keeper) =>
    keeper.keep.pipe(Effect.andThen(asking(keeper.compare)), Effect.andThen(keeper.keep)),
  );

  const step = <A, E, R>(minute: number, change: Effect.Effect<A, E, R>) =>
    TestClock.setTime(time(minute)).pipe(Effect.andThen(change), Effect.andThen(keep));
  const sent = (state: WorkDoneState, minute: number, news: Partial<WorkDoneNews>) => {
    const announced = announce(
      state,
      { threadId: captain, text: TICKET, title: TICKET, isInProgress: false, ...news },
      at(minute),
    )!;
    return addMessage(announced.state, announced.id, {
      itemId: TurnItemId.make(`said-${minute}`),
      runId: null,
      type: "news",
      at: at(minute),
    });
  };
  const work = (slug: string, edit: (state: WorkDoneState) => WorkDoneState) =>
    projects.changeWorkDone(slug, (state) => Effect.succeed([edit(state), undefined] as const));
  /** The user writes back about a notification of this chat. */
  const answers = (id: string, minute: number, slug = "setup") =>
    work(slug, (state) =>
      addMessage(state, id, {
        itemId: TurnItemId.make(`reply-${minute}`),
        runId: null,
        type: "reply",
        at: at(minute),
      }),
    );
  /** The rows of the main chats, by the message each opens, then those of every other place. */
  const rows = Effect.gen(function* () {
    const now = at(59);
    const open = (state: WorkDoneState) => workDonePage(state, { list: "active", now }).entries;
    const messages = new Set<string>();
    for (const slug of ["setup", "other"]) {
      for (const { messages: said } of open(yield* projects.workDone(slug))) {
        const { itemId } = said.findLast(({ type }) => type === "news")!;
        messages.add(`${slug === "setup" ? "" : `${slug}:`}${itemId}`);
      }
    }
    return [
      ...messages,
      ...open(yield* chats.sent).map(({ threadId }) => `chat:${threadId}`),
      ...(yield* groups.groups).flatMap(({ id, mentions }) =>
        mentions.flatMap(({ settledAt }) => (settledAt === undefined ? [`group:${id}`] : [])),
      ),
    ].toSorted();
  });
  const wakes = Effect.gen(function* () {
    return [
      ...settledWaits(yield* chats.sent),
      ...settledWaits(yield* projects.workDone("setup")),
      ...settledGroupWaits(yield* groups.groups),
    ].map(({ threadId, isElsewhere }) => [threadId, isElsewhere === true]);
  });
  return {
    projects,
    chats,
    groups,
    compared,
    compare,
    restart,
    step,
    sent,
    work,
    answers,
    rows,
    wakes,
  };
});

const group: AgentGroup = {
  id: "g1",
  threadId: ThreadId.make("group:1"),
  name: "Support",
  purpose: "Tickets",
  private: true,
  createdAt: 0,
  lastPostAt: 0,
  recentPosts: [],
  mentions: [],
  members: [
    { threadId: captain, handle: "captain", unread: 0, told: 0 },
    { threadId: ThreadId.make("desk"), handle: "desk", unread: 0, told: 0 },
  ],
  left: [],
  wakes: [],
  privateRuns: [],
};
const post = (current: AgentGroup, minute: number, author: string, title = TICKET) =>
  withPost(
    current,
    {
      id: `post-${minute}`,
      text: `@user ${title}`,
      title,
      author: ThreadId.make(author),
      at: time(minute),
      waits: true,
    },
    { from: author, now: time(minute), woken: new Set() },
  );

it.effect("a question asked again keeps one row, which goes once the user answered it", () =>
  Effect.gen(function* () {
    const { compared, compare, projects, step, sent, work, answers, rows, wakes } = yield* setup;
    const asks = (minute: number, title: string, waits = true) =>
      step(
        minute,
        work("setup", (state) => sent(state, minute, { text: title, title, waits })),
      ).pipe(Effect.andThen(compare));
    yield* asks(10, TICKET);
    expect(yield* rows).toEqual(["said-10"]);
    // In the same words, only as a title, and then in other words.
    yield* asks(11, TICKET, false);
    expect(yield* rows).toEqual(["said-11"]);
    yield* asks(12, "Shall I send the ticket to the label shop now?");
    expect(yield* rows).toEqual(["said-12"]);

    yield* asks(13, "Which day should the visit be?");
    yield* compare;
    expect(yield* rows).toEqual(["said-12", "said-13"]);
    // Each pair is looked at once.
    expect(compared).toHaveLength(3);

    // The oldest of the two is the one asked again.
    yield* asks(14, "Shall I send that ticket today?");
    expect(yield* rows).toEqual(["said-13", "said-14"]);
    // Nobody hears of a question that only moved.
    expect(yield* wakes).toEqual([]);

    yield* step(15, answers("w5", 15));
    expect(yield* rows).toEqual(["said-13"]);
    // The answer itself reached its captain.
    expect(yield* wakes).toEqual([]);
    expect((yield* projects.workDone("setup")).entries.map(({ settledAs }) => settledAs)).toEqual([
      "replaced",
      "replaced",
      "replaced",
      undefined,
      "answered",
    ]);
  }).pipe(Effect.provide(layer)),
);

it.effect("a problem stays until it is fixed, whatever becomes of the question in it", () =>
  Effect.gen(function* () {
    const { compare, step, sent, work, answers, rows, projects } = yield* setup;
    const title = "The ticket was refused. Can I send it again?";
    const problem = Effect.map(projects.workDone("setup"), ({ entries }) => entries[0]);
    const failed = (minute: number) =>
      step(
        minute,
        work("setup", (state) =>
          sent(state, minute, {
            text: title,
            title,
            isProblem: true,
            waits: true,
            ...(minute === 10 ? {} : { id: "w1" }),
          }),
        ),
      );
    yield* failed(10);
    yield* step(11, answers("w1", 11));
    expect(yield* rows).toEqual(["said-10"]);
    expect(yield* problem).toMatchObject({ title: "The ticket was refused", isProblem: true });

    // Asked again, it is a question once more, and once more elsewhere only that one is.
    yield* failed(20);
    expect(yield* problem).toMatchObject({ title });
    yield* step(
      21,
      work("setup", (state) => sent(state, 21, { waits: true })),
    );
    yield* compare;
    expect(yield* rows).toEqual(["said-20", "said-21"]);
    expect(yield* problem).toMatchObject({ title: "The ticket was refused", isProblem: true });
    yield* step(22, answers("w2", 22));
    expect(yield* rows).toEqual(["said-20"]);
    yield* step(
      23,
      work("setup", (state) => sent(state, 23, { id: "w1", title: "The ticket is through" })),
    );
    expect(yield* problem).not.toHaveProperty("isProblem");
  }).pipe(Effect.provide(layer)),
);

it.effect("what the user does with a question reaches its other places, and so does undo", () =>
  Effect.gen(function* () {
    const { chats, groups, compare, step, sent, work, answers, rows, wakes } = yield* setup;
    const open = ["chat:desk", "group:g1", "group:g1", "other:said-30", "said-30", "said-31"];
    yield* groups.add(group);
    yield* step(
      30,
      work("setup", (state) => sent(state, 30, { waits: true })).pipe(
        // Another project asks the same, in the same words.
        Effect.andThen(
          work("other", (state) =>
            sent(state, 30, { threadId: ThreadId.make("other-captain"), waits: true }),
          ),
        ),
        // The same captain has another question.
        Effect.andThen(
          work("setup", (state) =>
            sent(state, 31, { text: "Which day suits you?", title: "Which day suits you?" }),
          ),
        ),
        Effect.andThen(
          chats.changeSent((state) => [
            sent(state, 32, { threadId: ThreadId.make("desk"), waits: true }),
            undefined,
          ]),
        ),
        Effect.andThen(
          groups.change("g1", (current) => post(post(current, 32, "desk"), 33, "captain")),
        ),
      ),
    );
    yield* compare;
    expect(yield* rows).toEqual(open);

    yield* step(
      35,
      groups.change("g1", (current) =>
        withMentionChange(current, { type: "settle", postId: MessageId.make("post-33") }, at(35))!,
      ),
    );
    expect(yield* rows).toEqual(["said-31"]);
    // Each agent hears of it once: the captain through its group.
    expect((yield* wakes).toSorted()).toEqual([
      ["captain", false],
      ["desk", true],
      ["desk", true],
    ]);

    yield* step(
      36,
      groups.change("g1", (current) =>
        withMentionChange(current, { type: "restore", postId: MessageId.make("post-33") }, at(36))!,
      ),
    );
    expect(yield* rows).toEqual(open);
    expect(yield* wakes).toEqual([]);

    // Settled in one project, it goes everywhere, and comes back from another.
    const changes = (slug: string, type: "settle" | "restore", minute: number) =>
      step(
        minute,
        work(slug, (state) =>
          changeActivity(state, { type, workDone: ["w1"], responsibilities: [] }, at(minute)),
        ),
      );
    yield* changes("other", "settle", 37);
    expect(yield* rows).toEqual(["said-31"]);
    yield* changes("setup", "restore", 38);
    expect(yield* rows).toEqual(open);

    // An answer reaches the captain by itself, so it hears of it nowhere else.
    yield* step(40, answers("w1", 40));
    expect(yield* rows).toEqual(["said-31"]);
    expect(yield* wakes).toEqual([
      ["desk", true],
      ["desk", true],
    ]);
  }).pipe(Effect.provide(layer)),
);

it.effect("keeps questions apart that only read the same", () =>
  Effect.gen(function* () {
    const { chats, compare, groups, step, sent, work, answers, rows } = yield* setup;
    yield* groups.add(group);
    const title = "Can I merge the change now?";
    yield* step(
      10,
      work("setup", (state) => sent(state, 10, { text: title, title, waits: true })).pipe(
        Effect.andThen(
          work("other", (state) =>
            sent(state, 10, {
              threadId: ThreadId.make("other-captain"),
              text: title,
              title,
              waits: true,
            }),
          ),
        ),
        Effect.andThen(groups.change("g1", (current) => post(current, 10, "captain", title))),
        Effect.andThen(
          chats.changeSent((state) => [
            sent(state, 5, {
              threadId: ThreadId.make("desk"),
              text: title,
              title,
              waits: true,
            }),
            undefined,
          ]),
        ),
      ),
    );
    yield* compare;
    yield* step(25, answers("w1", 25));
    expect(yield* rows).toEqual(["chat:desk", "group:g1", "other:said-10"]);
    // Answered in the group, by quoting the post there.
    yield* step(
      26,
      groups.change("g1", (current) =>
        withAnswered(
          current,
          new Set(["post-10"]),
          { postId: MessageId.make("reply-26"), text: "Fine", at: at(26) },
          new Set(),
        ),
      ),
    );
    expect(yield* rows).toEqual(["chat:desk", "other:said-10"]);
  }).pipe(Effect.provide(layer)),
);

it.effect("an answer to a problem reaches the same question elsewhere", () =>
  Effect.gen(function* () {
    const { chats, compare, projects, step, sent, work, answers, rows, wakes } = yield* setup;
    const title = "The order failed. Can I send the ticket again?";
    yield* step(
      10,
      work("setup", (state) =>
        sent(state, 10, { text: title, title, isProblem: true, waits: true }),
      ).pipe(
        Effect.andThen(
          chats.changeSent((state) => [
            sent(state, 11, { threadId: ThreadId.make("desk"), title, waits: true }),
            undefined,
          ]),
        ),
      ),
    );
    yield* compare;
    expect(yield* rows).toEqual(["chat:desk", "said-10"]);
    yield* step(12, answers("w1", 12));
    expect(yield* rows).toEqual(["said-10"]);
    expect((yield* projects.workDone("setup")).entries[0]).toMatchObject({
      title: "The order failed",
      isProblem: true,
      answeredAt: at(12),
    });
    // Its captain has the answer already. The other agent only hears that there is one.
    expect(yield* wakes).toEqual([["desk", true]]);
  }).pipe(Effect.provide(layer)),
);

it.effect("an answer right before a restart still reaches the same question elsewhere", () =>
  Effect.gen(function* () {
    const { chats, restart, step, sent, work, answers, rows, wakes } = yield* setup;
    yield* step(
      10,
      work("setup", (state) => sent(state, 10, { waits: true })).pipe(
        Effect.andThen(
          chats.changeSent((state) => [
            sent(state, 11, { threadId: ThreadId.make("desk"), waits: true }),
            undefined,
          ]),
        ),
      ),
    );
    yield* TestClock.setTime(time(13));
    yield* answers("w1", 12);
    expect(yield* rows).toEqual(["chat:desk"]);
    yield* restart;
    expect(yield* rows).toEqual([]);
    expect(yield* wakes).toEqual([["desk", true]]);
  }).pipe(Effect.provide(layer)),
);
