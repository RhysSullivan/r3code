import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as AgentGroupStore from "../agentGroups/AgentGroupStore.ts";
import * as ServerConfig from "../config.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";
import * as ChatNotificationStore from "./ChatNotificationStore.ts";
import { askedAgain } from "./questions.ts";
import { makeQuestionKeeper } from "./QuestionReactor.ts";
import * as TopicProjectStore from "./TopicProjectStore.ts";
import {
  addMessage,
  addReply,
  announce,
  changeActivity,
  latestNotifications,
  freshToWeigh,
  needOf,
  newsToWeigh,
  weighed,
  withAnswer,
  type WorkDoneNews,
  type WorkDoneState,
  workDonePage,
} from "./workDone.ts";

const stores = Layer.mergeAll(
  TopicProjectStore.layer,
  ChatNotificationStore.layer,
  AgentGroupStore.layer,
);
/** Outlives the server, as the disk does. */
const disk = Layer.mergeAll(
  ServerConfig.layerTest(process.cwd(), { prefix: "t3-resolved-" }),
  ServerSettings.layerTest(),
  ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
).pipe(Layer.provideMerge(NodeServices.layer));

const time = (minute: number) => Date.UTC(2026, 11, 29, 18, minute);
const at = (minute: number) => DateTime.formatIso(DateTime.makeUnsafe(time(minute)));
const captain = ThreadId.make("captain");
const slug = "setup";

/** The small model: what it was asked, and whether it can say anything at all. */
const model = { asked: new Array<string>(), isAway: false };

/** The whole messages in the chat, by their ids. */
const messages = new Map<string, string>();

/** A server that starts on what is on the disk, does something, and has its reactors run. */
const run = <A, E, R>(
  minute: number,
  use: (
    projects: TopicProjectStore.TopicProjectStore["Service"],
    /** Whether it wants another try, because no model could say. */
    look: Effect.Effect<boolean>,
  ) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const services = yield* Layer.build(Layer.fresh(stores));
    yield* TestClock.setTime(time(minute));
    const { keep, weigh, compare } = yield* makeQuestionKeeper.pipe(
      Effect.provideService(ProjectionStore.ProjectionStoreV2, {
        getThread: () =>
          Effect.succeed({ modelSelection: { instanceId: "codex", model: "small" } }),
        // The stores keep only how a message begins.
        getThreadRecords: (_: ThreadId, __: unknown, { turnItemId }: { turnItemId: string }) =>
          Effect.sync(() => ({
            turnItems: [
              {
                type: "dynamic_tool",
                toolName: "mcp__t3-code__message_user",
                status: "completed",
                output: { sentMessage: messages.get(turnItemId) ?? "Something" },
              },
            ],
          })),
      } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
      Effect.provideContext(services),
    );
    const look = keep.pipe(
      Effect.andThen(weigh),
      Effect.flatMap((isUnfinished) => Effect.map(compare, (isUnsure) => isUnfinished || isUnsure)),
      Effect.tap(() => keep),
      Effect.provideService(TextGenerators.TextGenerators, {
        runner: () =>
          Effect.succeed((request) => {
            const [, quoted = '""'] = /The message:\n(.*)/u.exec(request.prompt) ?? [];
            const news: string = JSON.parse(quoted);
            model.asked.push(news.split("\n")[0]!);
            return TextGenerationOperations.decodeJsonReply(
              request,
              "test",
              model.isAway
                ? "no idea"
                : JSON.stringify({ needs: /type your/iu.test(news) ? "sign_in" : "news" }),
            );
          }),
        listModels: () => Effect.die("Unexpected model search"),
      }),
    );
    const projects = Context.get(services, TopicProjectStore.TopicProjectStore);
    yield* keep;
    const result = yield* use(projects, look);
    yield* look;
    return result;
  }).pipe(Effect.scoped);

/** What stands open in the user's Notifications. */
const rows = (projects: TopicProjectStore.TopicProjectStore["Service"]) =>
  Effect.map(projects.workDone(slug), (state) =>
    workDonePage(state, { list: "active", now: at(59) }).entries.map(({ title }) => title),
  );

const send = (minute: number, news: Partial<WorkDoneNews>) => (state: WorkDoneState) => {
  const sent = announce(
    state,
    { threadId: captain, text: news.title ?? "", isInProgress: false, ...news },
    at(minute),
  )!;
  return addMessage(sent.state, sent.id, {
    itemId: TurnItemId.make(`news-${minute}`),
    runId: null,
    type: "news",
    at: at(minute),
  });
};
const settle = (minute: number) => (state: WorkDoneState) =>
  changeActivity(
    state,
    { type: "settle", workDone: state.entries.map(({ id }) => id), responsibilities: [] },
    at(minute),
  );
const work = (
  projects: TopicProjectStore.TopicProjectStore["Service"],
  ...edits: ReadonlyArray<(state: WorkDoneState) => WorkDoneState>
) =>
  projects.changeWorkDone(slug, (state) =>
    Effect.succeed([edits.reduce((now, edit) => edit(now), state), undefined] as const),
  );

it.effect("what the user is done with stays so over a restart, until something needs them", () =>
  Effect.gen(function* () {
    model.asked = [];
    yield* run(10, (projects) =>
      Effect.gen(function* () {
        yield* projects.create({ name: "Setup" });
        yield* projects.update(slug, { coordinatorThreadId: captain });
        yield* work(projects, send(10, { title: "The lamp works" }), settle(20));
      }),
    );
    yield* run(30, (projects) => work(projects, send(30, { id: "w1", title: "It is blue now" })));
    yield* run(40, (projects) =>
      Effect.gen(function* () {
        expect(yield* rows(projects)).toEqual([]);
        // The newer words are there for whoever looks at what is settled.
        expect((yield* projects.workDone(slug)).entries).toMatchObject([
          { title: "It is blue now", settledAt: at(20) },
        ]);
        yield* work(projects, send(40, { id: "w1", title: "Which blue do you want?" }));
        expect(yield* rows(projects)).toEqual(["Which blue do you want?"]);
      }),
    );
    yield* run(50, (projects) =>
      Effect.gen(function* () {
        expect(yield* rows(projects)).toEqual(["Which blue do you want?"]);
        // Once more they are done with it, and hear that it is.
        yield* work(projects, settle(51), send(52, { id: "w1", title: "It is dark blue" }));
      }),
    );
    yield* run(55, (projects) => Effect.map(rows(projects), (open) => expect(open).toEqual([])));
    // Each was weighed once, also over the restarts. A question comes back before that.
    expect(model.asked).toEqual(["It is blue now", "Which blue do you want?", "It is dark blue"]);
  }).pipe(Effect.provide(disk)),
);

it.effect("brings back what the user must do though its agent only said so", () =>
  Effect.gen(function* () {
    model.asked = [];
    const title = "Type your library PIN before Friday";
    yield* run(10, (projects, look) =>
      Effect.gen(function* () {
        yield* projects.create({ name: "Setup" });
        yield* projects.update(slug, { coordinatorThreadId: captain });
        yield* work(projects, send(10, { title: "The library card is ready" }), settle(11));
        yield* work(projects, send(20, { id: "w1", title }));
        expect(yield* rows(projects)).toEqual([]);
        yield* look;
        expect(yield* rows(projects)).toEqual([title]);
        // They settle it again, and that is the end of it.
        yield* work(projects, settle(21));
        yield* look;
        expect(yield* rows(projects)).toEqual([]);

        // What they have to do can stand at the end of a long message.
        messages.set("news-30", `${"The setup goes on. ".repeat(20)}Type your password by Friday.`);
        yield* work(projects, send(30, { id: "w1", title: "The setup is almost done" }));
        yield* look;
        expect(yield* rows(projects)).toEqual(["The setup is almost done"]);

        // What nobody weighed back then stays as the user left it.
        yield* work(projects, settle(31), send(32, { id: "w1", title: "Type your name too" }));
        yield* TestClock.setTime(time(93));
        yield* look;
        expect(yield* rows(projects)).toEqual([]);
      }),
    );
    expect(model.asked).toEqual([title, "The setup is almost done"]);
  }).pipe(Effect.provide(disk)),
);

it.effect("leaves news that no model can weigh where the user put it", () =>
  Effect.gen(function* () {
    model.asked = [];
    model.isAway = true;
    yield* run(10, (projects, look) =>
      Effect.gen(function* () {
        yield* projects.create({ name: "Setup" });
        yield* projects.update(slug, { coordinatorThreadId: captain });
        yield* work(
          projects,
          send(10, { title: "The library card is ready" }),
          settle(11),
          send(20, { id: "w1", title: "The disk is full" }),
        );
        expect([yield* look, yield* look, yield* look]).toEqual([true, true, false]);
        expect(yield* rows(projects)).toEqual([]);
        // It is not asked about that one again.
        const asked = model.asked.length;
        yield* look;
        expect(model.asked).toHaveLength(asked);
      }),
    );
  }).pipe(Effect.ensuring(Effect.sync(() => void (model.isAway = false))), Effect.provide(disk)),
);

/** What the marks in Notifications say, by the title of their row. */
const marks = (projects: TopicProjectStore.TopicProjectStore["Service"]) =>
  Effect.map(projects.workDone(slug), (state) => {
    const ofChat = latestNotifications(state, at(59)).get(captain)?.needs ?? [];
    const found = state.entries.flatMap((entry) => {
      const kind = entry.settledAt === undefined ? needOf(entry) : undefined;
      return kind === undefined ? [] : [[entry.title, kind] as const];
    });
    // The chat has the same mark on the message.
    expect(ofChat.map(({ kind }) => kind)).toEqual(found.map(([, kind]) => kind));
    return Object.fromEntries(found);
  });

it.effect("marks what waits for the user, until they did it or newer word needs nothing", () =>
  Effect.gen(function* () {
    model.asked = [];
    yield* run(10, (projects, look) =>
      Effect.gen(function* () {
        yield* projects.create({ name: "Setup" });
        yield* projects.update(slug, { coordinatorThreadId: captain });
        yield* work(
          projects,
          send(1, { title: "The lamp works" }),
          send(2, { title: "The offer for the shed", waits: true }),
          send(3, { title: "Which blue do you want?" }),
          send(4, { title: "Type your password" }),
        );
        // What its agent says needs no model.
        const said = { "The offer for the shed": "reply", "Which blue do you want?": "reply" };
        expect(yield* marks(projects)).toEqual(said);
        yield* look;
        expect(yield* marks(projects)).toEqual({ ...said, "Type your password": "sign_in" });
        yield* look;
        // Each was weighed once. Without a message, the model compared two questions.
        expect(model.asked.filter(Boolean)).toHaveLength(4);

        // The password is in, the offer is taken back, and the user settled the blue.
        yield* work(
          projects,
          send(20, { id: "w4", title: "You are signed in" }),
          send(21, { id: "w2", title: "The offer is gone", isWithdrawn: true }),
        );
        expect(yield* marks(projects)).toEqual({ "Which blue do you want?": "reply" });
        yield* look;
        yield* work(projects, settle(22));
        expect(yield* marks(projects)).toEqual({});
      }),
    );
  }).pipe(Effect.provide(disk)),
);

it.effect("keeps the mark of what asks openly when no model can say more", () =>
  Effect.gen(function* () {
    model.isAway = true;
    yield* run(10, (projects, look) =>
      Effect.gen(function* () {
        yield* projects.create({ name: "Setup" });
        yield* projects.update(slug, { coordinatorThreadId: captain });
        yield* work(
          projects,
          send(1, { title: "Which blue do you want?" }),
          send(2, { title: "Type your password" }),
        );
        yield* look;
        yield* look;
        yield* look;
        expect(yield* marks(projects)).toEqual({ "Which blue do you want?": "reply" });
      }),
    );
  }).pipe(Effect.ensuring(Effect.sync(() => void (model.isAway = false))), Effect.provide(disk)),
);

it("weighs an answer the user read as it came in, which comes back if it needs them", () => {
  const asked = addReply(
    send(1, { title: "The lamp works" })({ version: 1, nextId: 1, entries: [] } as WorkDoneState),
    "w1",
    { itemId: TurnItemId.make("r1"), runId: null, type: "reply", at: at(2) },
  );
  const answer = (title: string) =>
    withAnswer(
      asked,
      "w1",
      TurnItemId.make("r1"),
      { itemId: TurnItemId.make("a1"), runId: null, at: at(3), text: title },
      { title, more: false, seenAt: at(4) },
    ).entries[0]!;
  // One that asks stays from the start.
  expect(needOf(answer("Which lamp do you mean?"))).toBe("reply");
  const read = answer("The lamp service signed me out");
  expect(read.settledAt).toBe(at(4));
  expect(newsToWeigh(read)?.itemId).toBe("a1");
  const needed = weighed(read, TurnItemId.make("a1"), "sign_in");
  expect([needed.settledAt, needOf(needed)]).toEqual([undefined, "sign_in"]);
  const news = weighed(read, TurnItemId.make("a1"), undefined);
  expect([news.settledAt, newsToWeigh(news)]).toEqual([at(4), undefined]);
});

it("marks what an agent asks after the question of its problem was answered", () => {
  const problem = send(1, { title: "Which server do I restart?", isProblem: true, waits: true })({
    version: 1,
    nextId: 1,
    entries: [],
  } as WorkDoneState);
  const answered = addReply(problem, "w1", {
    itemId: TurnItemId.make("r1"),
    runId: null,
    type: "reply",
    at: at(2),
  });
  expect(needOf(answered.entries[0]!)).toBeUndefined();
  expect(newsToWeigh(answered.entries[0]!)).toBeUndefined();
  const again = withAnswer(
    answered,
    "w1",
    TurnItemId.make("r1"),
    { itemId: TurnItemId.make("a1"), runId: null, at: at(3), text: "Which region?" },
    { title: "Which region?", more: false },
  );
  expect(needOf(again.entries[0]!)).toBe("reply");
  // Asked once more elsewhere in the chat, this one goes.
  const older = new Set(["a1"]);
  expect(needOf(askedAgain(again, older, at(5)).entries[0]!)).toBeUndefined();
});

it("leaves old news of a settled entry alone, and looks once at what the user read", () => {
  const state = [
    send(1, { title: "The lamp works" }),
    settle(2),
    send(3, { id: "w1", title: "It needs a new bulb" }),
  ].reduce((now, edit) => edit(now), { version: 1, nextId: 1, entries: [] } as WorkDoneState);
  const [entry] = state.entries;
  expect(freshToWeigh(entry!, at(59))?.itemId).toBe("news-3");
  expect(freshToWeigh(entry!, "2026-12-29T19:30:00.000Z")).toBeUndefined();
  const known = { ...entry!, settledAt: at(5), isJustRead: true as const };
  const need = { itemId: TurnItemId.make("news-3") };
  expect(newsToWeigh(known)?.itemId).toBe("news-3");
  expect(newsToWeigh({ ...known, need })).toBeUndefined();
  // One that came back before there were marks still gets its own.
  const { settledAt: _, ...open } = entry!;
  const before = { ...open, weighed: { ...need, needsUser: true } };
  expect(newsToWeigh(before)?.itemId).toBe("news-3");
});

it("lets go of a thing to do after a while, but never of a question", () => {
  const old = [
    send(1, { title: "Buy the rain cover" }),
    send(2, { title: "Buy the wire", waits: true }),
    send(3, { title: "The shed" }),
  ].reduce((state, edit) => edit(state), { version: 1, nextId: 1, entries: [] } as WorkDoneState);
  const needs = ["act", "act", "approve"] as const;
  const state = {
    ...old,
    entries: old.entries.map((entry, index) =>
      weighed(entry, TurnItemId.make(`news-${index + 1}`), needs[index]),
    ),
  };
  const open = (now: string) =>
    workDonePage(state, { list: "active", now }).entries.map(({ title }) => title);
  expect(open(at(59))).toHaveLength(3);
  const later = "2027-02-01T00:00:00.000Z";
  expect(open(later).toSorted()).toEqual(["Buy the wire", "The shed"]);
  const inChat = (now: string) => latestNotifications(state, now).get(captain)?.needs;
  expect([inChat(at(59)), inChat(later)].map((needs) => needs?.length)).toEqual([3, 2]);
});

/** The finished one once came back too. */
it.effect.each([
  {
    asked: "Your gate order is released: $80 due today",
    finished: "Your second gate is paid and delivered",
    next: { title: "Can I ask how late you can cancel?" },
  },
  {
    asked: "Can I paint the shed?",
    finished: "The shed is painted",
    next: { title: "May I hang a sign on it?" },
  },
  {
    asked: "Can I paint the shed?",
    finished: "The shed is painted",
    next: { title: "The paint came off the door", isProblem: true },
  },
])("shows what is new about a task alone: $next.title", ({ asked, finished, next }) =>
  Effect.gen(function* () {
    model.isAway = true;
    const responsibilities = ["r1"];
    yield* run(10, (projects, look) =>
      Effect.gen(function* () {
        yield* projects.create({ name: "Setup" });
        yield* projects.update(slug, { coordinatorThreadId: captain });
        yield* work(
          projects,
          send(10, { title: asked, waits: true, isProblem: true, responsibilities }),
          settle(11),
          send(20, { id: "w1", title: finished, responsibilities }),
        );
        yield* look;
        yield* work(projects, send(28, { ...next, responsibilities }));
        for (let tries = 0; tries < 4; tries += 1) yield* look;
        expect(yield* rows(projects)).toEqual([next.title]);
      }),
    );
  }).pipe(Effect.ensuring(Effect.sync(() => void (model.isAway = false))), Effect.provide(disk)),
);
