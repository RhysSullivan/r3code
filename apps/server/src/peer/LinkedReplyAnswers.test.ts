import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Command } from "@t3tools/contracts/orchestrationV2";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { wakeText } from "../agentGroups/AgentGroupPosts.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";
import * as LinkedMentions from "./LinkedMentions.ts";
import * as LinkedReplyAnswers from "./LinkedReplyAnswers.ts";

const worker = ThreadId.make("worker");
const home = EnvironmentId.make("home");
const wake = wakeText(
  { id: "g1", name: "Worker", lineOf: worker },
  { threadId: worker, handle: "worker", unread: 0, told: 0 },
  "the user",
  { id: "p1", text: "Which red?", at: 0, author: undefined, depth: 0 },
);

/** A worker whose user wrote back, on a machine of its own. */
const world = () => {
  const judge = { says: { answered: [1], more: [] } as object | null, only: "" };
  const items = new Array<object>();
  const runs = new Array<object>();
  const sent = new Array<Extract<OrchestrationV2Command, { type: "message.dispatch" }>>();
  const shell = {
    id: worker,
    title: "Painting",
    modelSelection: { instanceId: "codex", model: "small" },
    activeRunId: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: new Array<object>(),
    delegatedFrom: { environmentId: home, threadId: "captain", title: "Captain" },
    lineage: { relationshipToParent: null, parentThreadId: null },
  };
  const threads = {
    getThreadShell: () => Effect.succeed(shell),
    getThreadRecords: () => Effect.sync(() => ({ turnItems: items, runs, subagents: [] })),
    dispatch: (command: OrchestrationV2Command) =>
      Effect.sync(() => {
        if (command.type === "message.dispatch") sent.push(command);
      }),
  } as unknown as ThreadManagement.ThreadManagementService["Service"];
  const add = (runId: string, fields: object) =>
    items.push({
      id: `item-${items.length}`,
      ordinal: items.length + 1,
      status: "completed",
      runId,
      // Never too old for an answer.
      updatedAt: DateTime.makeUnsafe("2100-01-01T00:00:00.000Z"),
      ...fields,
    });
  return {
    judge,
    shell,
    sent,
    run: (id: string, status = "completed", userMessageId = `message-${id}`) =>
      runs.push({ id, status, userMessageId, ordinal: runs.length + 1 }),
    wrote: (runId: string, text = wake) =>
      add(runId, { type: "user_message", messageId: MessageId.make(`wake-${runId}`), text }),
    /** T3 Code's own word to the worker begins the turn, and is kept without its message id. */
    asked: (runId: string, { notification }: (typeof sent)[number]) =>
      add(runId, { type: "notification", ...notification }),
    says: (runId: string, text: string) => add(runId, { type: "assistant_message", text }),
    sends: (runId: string, message: string) =>
      add(runId, {
        type: "dynamic_tool",
        toolName: "send_to_user",
        input: { message },
        output: { sentMessage: message },
      }),
    mentions: (runId: string) =>
      add(runId, {
        type: "dynamic_tool",
        toolName: "send_to_user",
        input: { message: "Signal red", mention: { title: "It is signal red" } },
        output: { sentMessage: "Signal red" },
      }),
    layer: LinkedMentions.layer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          Layer.succeed(ThreadManagement.ThreadManagementService, threads),
          Layer.succeed(ServerEnvironment.ServerEnvironment, {
            getEnvironmentId: Effect.succeed(EnvironmentId.make("box")),
          } as ServerEnvironment.ServerEnvironment["Service"]),
          Layer.succeed(TextGenerators.TextGenerators, {
            runner: () =>
              Effect.succeed((request) =>
                TextGenerationOperations.decodeJsonReply(
                  request,
                  "test",
                  judge.says === null
                    ? "no idea"
                    : JSON.stringify({
                        title: "",
                        ...(request.prompt.split("The agent's message:")[1]?.includes(judge.only)
                          ? judge.says
                          : { answered: [], more: [] }),
                      }),
                ),
              ),
            listModels: () => Effect.die("Unexpected model search"),
          }),
          Layer.succeed(LinkedMentions.LinkedMentionAnswerWait, 0),
          ServerConfig.layerTest(process.cwd(), { prefix: "t3-linked-answers-" }),
          NodeCrypto.layerSecureRandom,
        ).pipe(Layer.provideMerge(NodeServices.layer)),
      ),
    ),
  };
};

/** What the home collects next, after which it is gone. Only the test's own limit ends the wait. */
const collected = Effect.gen(function* () {
  const mentions = yield* LinkedMentions.LinkedMentions;
  const next = yield* mentions.next(home, undefined);
  if (next === undefined) return undefined;
  yield* mentions.settle(next.id, { type: "delivered" } as never, undefined);
  return next.text;
});
const nothing = collected.pipe(Effect.timeoutOption("50 millis"), Effect.map(Option.isNone));

it.live("what a worker answers its user goes to their machine once, without a mention", () => {
  const { judge, run, wrote, says, sends, sent, shell, layer } = world();
  return Effect.gen(function* () {
    const { answerHome } = yield* LinkedReplyAnswers.make;
    run("r1");
    wrote("r1");
    says("r1", "Let me look.");
    judge.says = { answered: [], more: [] };
    // Its work goes on in the background.
    shell.pendingBackgroundTasks = [{ awaited: true, kind: "command" }];
    yield* answerHome(worker);
    expect(yield* nothing).toBe(true);
    shell.pendingBackgroundTasks = [];
    run("r2");
    sends("r2", "Signal red.");
    says("r2", "Report: signal red.");
    judge.says = { answered: [1], more: [] };
    yield* answerHome(worker);
    expect(yield* collected).toBe("Signal red.");
    run("r3");
    says("r3", "All cleaned up.");
    yield* answerHome(worker);
    expect(yield* nothing).toBe(true);
    expect(sent).toEqual([]);
  }).pipe(Effect.provide(layer));
});

it.live("its own mention is enough, and an old reply stays as it was", () => {
  const { run, wrote, says, mentions, sent, layer } = world();
  return Effect.gen(function* () {
    const { answerHome } = yield* LinkedReplyAnswers.make;
    run("r0");
    wrote("r0", wake.replace("answer with `send", "give it with `send"));
    says("r0", "Old words.");
    yield* answerHome(worker);
    run("r1");
    wrote("r1");
    mentions("r1");
    says("r1", "Told them.");
    yield* answerHome(worker);
    expect(yield* nothing).toBe(true);
    expect(sent).toEqual([]);
  }).pipe(Effect.provide(layer));
});

it.live("half an answer of a turn that was cut off is asked for again, once", () => {
  const { run, wrote, says, sent, layer } = world();
  return Effect.gen(function* () {
    const { answerHome } = yield* LinkedReplyAnswers.make;
    run("r1", "failed");
    wrote("r1");
    says("r1", "It is sig");
    yield* answerHome(worker);
    expect(yield* nothing).toBe(true);
    expect(sent).toMatchObject([{ messageId: "message:linked-reply-unanswered:wake-r1" }]);
    run("r2", "completed", sent[0]!.messageId);
    says("r2", "Signal red.");
    yield* answerHome(worker);
    expect(yield* collected).toBe("Signal red.");
  }).pipe(Effect.provide(layer));
});

it.live("what it sent without a mention goes home, not its last remark", () => {
  const { run, wrote, says, sends, judge, layer } = world();
  return Effect.gen(function* () {
    const { answerHome } = yield* LinkedReplyAnswers.make;
    run("r1");
    wrote("r1");
    sends("r1", "Signal red. I'll look up the shop.");
    says("r1", "Told them.");
    judge.only = "Signal red";
    judge.says = { answered: [1], more: [1] };
    yield* answerHome(worker);
    expect(yield* collected).toBe("Signal red. I'll look up the shop.");
    run("r2");
    sends("r2", "Signal red is sold at the mill.");
    yield* answerHome(worker);
    expect(yield* collected).toBe("Signal red is sold at the mill.");
  }).pipe(Effect.provide(layer));
});

it.live(
  "a report in a later turn stays with the agent it is for, and the answer is asked for",
  () => {
    const { run, wrote, asked, says, sent, judge, layer } = world();
    return Effect.gen(function* () {
      const { answerHome } = yield* LinkedReplyAnswers.make;
      run("r1");
      wrote("r1");
      says("r1", "Let me look.");
      judge.only = "Report";
      run("r2");
      says("r2", "Report: the gate is signal red.");
      yield* answerHome(worker);
      expect(yield* nothing).toBe(true);
      expect(sent).toHaveLength(1);
      // Asked for it, whatever it says then is the answer.
      run("r3", "completed", sent[0]!.messageId);
      asked("r3", sent[0]!);
      says("r3", "Signal red.");
      yield* answerHome(worker);
      expect(yield* collected).toBe("Signal red.");
      expect(sent).toHaveLength(1);
    }).pipe(Effect.provide(layer));
  },
);

it.live.each(["Yes, go ahead", "Signed in", "Ok, I’m logged in now."])(
  "%s needs no answer",
  (yes) => {
    const { run, wrote, says, sent, layer } = world();
    return Effect.gen(function* () {
      const { answerHome } = yield* LinkedReplyAnswers.make;
      run("r1");
      wrote("r1", wake.replace("Which red?", yes));
      says("r1", "Report: done.");
      yield* answerHome(worker);
      expect(yield* nothing).toBe(true);
      expect(sent).toEqual([]);
    }).pipe(Effect.provide(layer));
  },
);

it.live("a reminder that got no answer is not sent again", () => {
  const { run, wrote, asked, says, sent, judge, layer } = world();
  return Effect.gen(function* () {
    const { answerHome } = yield* LinkedReplyAnswers.make;
    judge.says = { answered: [], more: [] };
    run("r1", "failed");
    wrote("r1");
    yield* answerHome(worker);
    expect(sent).toHaveLength(1);
    run("r2", "completed", sent[0]!.messageId);
    asked("r2", sent[0]!);
    yield* answerHome(worker);
    run("r3");
    says("r3", "Report: all done.");
    yield* answerHome(worker);
    expect(yield* nothing).toBe(true);
    expect(sent).toHaveLength(1);
  }).pipe(Effect.provide(layer));
});

it.live("a yes after a question leaves the question open", () => {
  const { run, wrote, says, sends, shell, judge, layer } = world();
  return Effect.gen(function* () {
    const { answerHome } = yield* LinkedReplyAnswers.make;
    judge.only = "Signal red";
    run("r1");
    wrote("r1");
    says("r1", "Let me look.");
    shell.pendingBackgroundTasks = [{ awaited: true, kind: "command" }];
    run("r2");
    wrote("r2", wake.replace("Which red?", "Yes"));
    says("r2", "Going on.");
    yield* answerHome(worker);
    expect(yield* nothing).toBe(true);
    shell.pendingBackgroundTasks = [];
    run("r3");
    sends("r3", "Signal red.");
    yield* answerHome(worker);
    expect(yield* collected).toBe("Signal red.");
  }).pipe(Effect.provide(layer));
});

it.live("the rest of an answer arrives after a restart too, and neither part twice", () => {
  const { run, wrote, sends, judge, layer } = world();
  return Effect.gen(function* () {
    const first = yield* LinkedReplyAnswers.make;
    judge.says = { answered: [1], more: [1] };
    run("r1");
    wrote("r1");
    sends("r1", "Signal red. I'll look up the shop.");
    yield* first.answerHome(worker);
    expect(yield* collected).toBe("Signal red. I'll look up the shop.");
    const second = yield* LinkedReplyAnswers.make;
    yield* second.answerHome(worker);
    expect(yield* nothing).toBe(true);
    run("r2");
    sends("r2", "The mill sells it.");
    yield* second.answerHome(worker);
    expect(yield* collected).toBe("The mill sells it.");
    const third = yield* LinkedReplyAnswers.make;
    run("r3");
    sends("r3", "All put away.");
    yield* third.answerHome(worker);
    expect(yield* nothing).toBe(true);
  }).pipe(Effect.provide(layer));
});

it.live("asked for the answer, it sends one, and its report stays with its caller", () => {
  const { run, wrote, asked, says, sends, sent, judge, layer } = world();
  return Effect.gen(function* () {
    const { answerHome } = yield* LinkedReplyAnswers.make;
    judge.says = { answered: [], more: [] };
    run("r1", "failed");
    wrote("r1");
    yield* answerHome(worker);
    run("r2", "completed", sent[0]!.messageId);
    asked("r2", sent[0]!);
    sends("r2", "Signal red.");
    says("r2", "Report: the gate is done.");
    yield* answerHome(worker);
    expect(yield* collected).toBe("Signal red.");
  }).pipe(Effect.provide(layer));
});

it.live("without a model, 'on it' is no answer while the work went on after it", () => {
  const { run, wrote, asked, says, sends, sent, shell, judge, layer } = world();
  return Effect.gen(function* () {
    const { answerHome } = yield* LinkedReplyAnswers.make;
    judge.says = null;
    run("r1");
    wrote("r1");
    says("r1", "On it.");
    shell.pendingBackgroundTasks = [{ awaited: true, kind: "command" }];
    yield* answerHome(worker);
    shell.pendingBackgroundTasks = [];
    run("r2");
    says("r2", "Report: the gate is signal red.");
    yield* answerHome(worker);
    expect(yield* nothing).toBe(true);
    expect(sent).toHaveLength(1);
    run("r3", "completed", sent[0]!.messageId);
    asked("r3", sent[0]!);
    sends("r3", "Signal red.");
    yield* answerHome(worker);
    expect(yield* collected).toBe("Signal red.");
  }).pipe(Effect.provide(layer));
});

it.live("two answers sent in one turn arrive together", () => {
  const { run, wrote, says, sends, judge, layer } = world();
  return Effect.gen(function* () {
    const { answerHome } = yield* LinkedReplyAnswers.make;
    judge.says = { answered: [1], more: [1] };
    run("r1");
    wrote("r1");
    wrote("r1", wake.replace("Which red?", "Which shop?"));
    sends("r1", "It is signal red.");
    sends("r1", "The mill sells it.");
    says("r1", "Told them both.");
    yield* answerHome(worker);
    expect(yield* collected).toContain("It is signal red.\n\nThe mill sells it.");
  }).pipe(Effect.provide(layer));
});
