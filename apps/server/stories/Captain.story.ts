import { assert, describe, it } from "@effect/vitest";
import { CommandId, MessageId, RunId, ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";

import { projectKickoffMessage } from "../src/orchestration-v2/captain.ts";
import { childReplyMessageId } from "../src/orchestration-v2/delegatedReply.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

describe("Spec: Captains", () => {
  const story = Story.make({
    name: "captain",
    settings: { captainsEnabled: true },
    providers: { codex: { driver: "codex", reportsSteerAcceptance: true } },
  });
  const captain = Thread.ref("captain");
  const sent = (id: string, text: string, by = captain) =>
    Provider.turnItem(by, {
      type: "dynamic_tool",
      id,
      status: "completed",
      toolName: "mcp__t3-code__message_user",
      input: { message: text },
      output: { sentMessage: text },
    });

  it.effect("briefs a promoted thread, keeps its private work quiet, and hands it back", () =>
    story(
      Story.runningTurn(captain, "ship the release"),
      Story.emit(Provider.turnCompleted(captain)),

      Story.advance("1 minute"),

      // Taking the role starts nothing. The brief rides on the user's next message instead.
      Story.when(Thread.captain(captain, true)),
      Story.call(Provider.unloadThread, { threadId: captain }),
      Story.succeed(Provider.unloadThread),
      Story.runs(captain, ["completed"]),
      Story.projection(captain, (projection) => {
        assert.strictEqual(projection.turnItems.at(-1)?.type, "system_notice");
      }),
      Story.shell(captain, (shell) => {
        assert.isNotNull(shell?.captain ?? null);
      }),
      Story.when(Thread.queue(captain, "take over the release")),
      Story.turnStarts(captain, /^take over the release\n[\s\S]*You are this thread's captain/),

      // The user is never queued behind the captain's own work.
      Story.when(Thread.queue(captain, "hold the android build")),
      Story.call(Provider.steerTurn, {
        threadId: captain,
        text: /^hold the android build\n\n\[T3 Code: you are the captain; never do work yourself\. The user sees only `message_user`\. Call it before any other tool/,
      }),
      Story.succeed(Provider.steerTurn),
      Story.emit(Provider.steerUpdated(captain, { status: "completed" })),
      Story.emit(sent("told", "Android is on hold.")),
      Story.emit(Provider.turnCompleted(captain)),
      Story.shell(captain, (shell) => {
        assert.isFalse(shell?.latestRunQuiet ?? false);
      }),

      // Text nobody can see must not mark the thread unread or notify.
      Story.when(Thread.queue(captain, "a worker finished", { createdBy: "agent" })),
      Story.turnStarts(
        captain,
        /^a worker finished\n\n\[[^[]*only for an answer you owe the user, or for what your instructions list for a mention\. [^[]*\]$/,
      ),
      Story.emit(Provider.assistantMessage(captain, "Noted, nothing to report.")),
      Story.emit(Provider.turnCompleted(captain)),
      Story.shell(captain, (shell) => {
        assert.isTrue(shell?.latestRunQuiet);
        // What it said before is still there to read.
        assert.isNotNull(shell?.lastResultAt ?? null);
      }),

      Story.advance("1 minute"),
      Story.when(Thread.captain(captain, false)),
      Story.call(Provider.unloadThread, { threadId: captain }),
      Story.succeed(Provider.unloadThread),
      Story.when(Thread.send(captain, "thanks")),
      Story.turnStarts(captain, /^thanks\n\n\[T3 Code: You are no longer a captain/),
      Story.emit(Provider.turnCompleted(captain)),
      Story.when(Thread.send(captain, "bye")),
      Story.turnStarts(captain, "bye"),
      Story.shell(captain, (shell) => {
        assert.isNull(shell?.captain ?? null);
      }),
    ),
  );

  const continues = Story.make({
    name: "captain-restart",
    settings: { captainsEnabled: true },
    continueThreadsAfterServerUpdate: true,
    providers: { codex: { driver: "codex", reportsSteerAcceptance: true } },
  });

  it.effect("a message that a restart cut off reaches the turn that carries on", () =>
    continues(
      Story.when(Thread.create(captain, { captain: true })),
      Story.when(Thread.send(captain, "ship the release")),
      Story.turnStarts(captain),
      Story.when(Thread.queue(captain, "and the web app")),
      Story.call(Provider.steerTurn, { threadId: captain }),
      Story.succeed(Provider.steerTurn),
      Story.emit(Provider.noWait(Provider.steerUpdated(captain, { status: "pending" }))),
      Story.reconcile("startup"),
      Story.turnStarts(captain, /^T3 Code restarted\./),
      Story.call(Provider.steerTurn, {
        threadId: captain,
        text: /^and the web app[^]*you may already have it/,
      }),
      Story.succeed(Provider.steerTurn),
    ),
  );

  it.effect("a message sent as a turn starts still reaches that turn after a restart", () => {
    return continues(
      Story.when(Thread.create(captain, { captain: true })),
      Story.when(Thread.send(captain, "ship the release")),
      Story.turnStarts(captain, /^ship the release/),
      Story.when(
        Thread.queue(captain, "worker report", {
          createdBy: "agent",
          creationSource: "mcp",
          explicitQueue: true,
        }),
      ),
      Story.reconcile("startup"),
      Story.call(Provider.startTurn, { threadId: captain, text: /^T3 Code restarted\./ }),
      // Both arrive while the continuation's turn is still starting.
      Story.when(Thread.queue(captain, "hold android")),
      Story.when(Thread.queue(captain, "and ios")),
      Story.advance("1 second"),
      Story.reconcile("startup", { abortInFlightCalls: true }),
      Story.turnStarts(captain, /hold android[^]*and ios/),
      Story.emit(Provider.turnCompleted(captain)),

      // Again as an agent's turn starts. That turn is started again and takes the message along.
      Story.call(Provider.startTurn, { threadId: captain, text: /worker report/ }),
      Story.when(Thread.queue(captain, "ship ios after all")),
      Story.advance("1 second"),
      Story.reconcile("startup", { abortInFlightCalls: true }),
      Story.call(Provider.startTurn, {
        threadId: captain,
        text: /worker report[^]*User message:\nship ios after all/,
      }),
      Story.succeed(Provider.startTurn),
    );
  });

  // regression: the user's question sat below T3's notices while agents kept waking the captain
  it.effect("the user joins a turn that an agent started, ahead of T3's waiting notices", () => {
    const notice = (text: string) =>
      Thread.queue(captain, text, { createdBy: "agent", creationSource: "server" });
    return story(
      Story.when(Thread.create(captain, { captain: true })),
      Story.when(Thread.send(captain, "worker one is done", { createdBy: "agent" })),
      Story.call(Provider.startTurn, { threadId: captain, text: /worker one is done/ }),
      Story.when(notice("how worker two's turn ended")),
      // Sent while the agent's turn still starts, then while it runs.
      Story.when(Thread.queue(captain, "how long did the fix take?")),
      Story.succeed(Provider.startTurn),
      Story.emit(Provider.turnRunning(captain)),
      Story.call(Provider.steerTurn, { threadId: captain, text: /^how long did the fix take\?/ }),
      Story.succeed(Provider.steerTurn),
      Story.emit(Provider.steerUpdated(captain, { status: "completed" })),
      Story.when(Thread.queue(captain, "and the phone?")),
      Story.call(Provider.steerTurn, { threadId: captain, text: /^and the phone\?/ }),
      Story.succeed(Provider.steerTurn),
      Story.emit(Provider.steerUpdated(captain, { status: "completed" })),
      Story.emit(Provider.turnCompleted(captain)),
      Story.turnStarts(captain, /how worker two's turn ended/),
    );
  });

  it.effect("a fresh session takes none of the messages that wait for the captain", () =>
    story(
      Story.when(Thread.create(captain, { captain: true })),
      Story.when(Thread.send(captain, "ship the release")),
      Story.turnStarts(captain),
      Story.emit(Provider.turnCompleted(captain)),
      Story.when(Thread.send(captain, "/compact")),
      Story.call(Provider.compactThread, { threadId: captain }),
      Story.succeed(Provider.compactThread),
      Story.emit(Provider.turnRunning(captain)),
      Story.when(
        Thread.queue(captain, "nightly check", { createdBy: "agent", freshContext: true }),
      ),
      Story.when(Thread.queue(captain, "android is out", { createdBy: "agent" })),
      Story.emit(Provider.turnCompleted(captain)),
      Story.turnStarts(captain, /nightly check(?![^]*android)/),
      Story.emit(Provider.turnCompleted(captain)),
      Story.turnStarts(captain, /android is out/),
      Story.emit(Provider.turnCompleted(captain)),
    ),
  );

  it.effect("a flood of reports takes one turn after the user's, and none arrives twice", () => {
    const worker = (index: number) => Thread.ref(`flood-worker-${index}`);
    // Five rounds of ten threads: three interim reports each, then one it was asked to queue and
    // one sent as urgent.
    const reports = Array.from({ length: 50 }, (_, index) => {
      const round = Math.floor(index / 10);
      const thread = index % 10;
      const interim = round < 3;
      return {
        text: `report ${round}.${thread}.`,
        command: Thread.queue(captain, `report ${round}.${thread}.`, {
          createdBy: "agent",
          creationSource: interim ? "server" : "mcp",
          senderThreadId: worker(thread),
          ...(interim
            ? { messageId: childReplyMessageId(RunId.make(`${index}`)), deliveryIntent: "auto" }
            : round === 3
              ? { explicitQueue: true }
              : { deliveryIntent: "steer" }),
        }),
      };
    });
    const expected = reports.map(({ text }) => text);
    return story(
      Story.when(Thread.create(captain, { captain: true })),
      Story.when(Thread.send(captain, "ship the release")),
      Story.turnStarts(captain),
      Story.emit(Provider.turnCompleted(captain)),
      Story.when(Thread.send(captain, "/compact")),
      Story.call(Provider.compactThread, { threadId: captain }),
      Story.succeed(Provider.compactThread),
      Story.emit(Provider.turnRunning(captain)),
      ...reports.slice(0, 25).map(({ command }) => Story.when(command)),
      Story.when(Thread.queue(captain, "how far are we?")),
      ...reports.slice(25).map(({ command }) => Story.when(command)),
      Story.emit(Provider.turnCompleted(captain)),
      Story.turnStarts(captain, /^how far are we\?(?![^]*report)/),
      Story.emit(Provider.turnCompleted(captain)),
      Story.turnStarts(captain, /report 0\.0\.[^]*report 4\.9\./),
      Story.emit(Provider.turnCompleted(captain)),
      Story.projection(captain, (p) => {
        assert.isFalse(p.runs.some((run) => run.status === "queued"));
        const run = p.runs.findLast(({ status }) => status === "completed");
        const delivered = p.messages.filter((message) => message.runId === run?.id);
        assert.sameMembers(
          delivered.flatMap(({ text }) => (text.startsWith("report") ? [text] : [])),
          expected,
        );
      }),
    );
  });

  it.effect("reports behind a notice join the turn that it starts", () =>
    story(
      Story.when(Thread.create(captain, { captain: true })),
      Story.when(Thread.send(captain, "ship the release")),
      Story.call(Provider.startTurn, { threadId: captain }),
      Story.when(
        Thread.queue(captain, "the build watch ended", {
          createdBy: "agent",
          creationSource: "server",
          notification: {
            source: { kind: "system" },
            outcome: "updated",
            summary: "The watch ended",
          },
        }),
      ),
      Story.succeed(Provider.startTurn),
      Story.emit(Provider.turnRunning(captain)),
      Story.when(
        Thread.queue(captain, "all tests passed", { createdBy: "agent", explicitQueue: true }),
      ),
      Story.emit(Provider.turnCompleted(captain)),
      Story.turnStarts(captain, /the build watch ended(?![^]*all tests passed)/),
      Story.call(Provider.steerTurn, { threadId: captain, text: /all tests passed/ }),
      Story.succeed(Provider.steerTurn),
      Story.emit(Provider.steerUpdated(captain, { status: "completed" })),
      Story.emit(Provider.turnCompleted(captain)),
      Story.projection(captain, (p) => {
        assert.isFalse(p.runs.some((run) => run.status === "queued"));
        assert.lengthOf(
          p.messages.filter(({ text }) => text === "all tests passed"),
          1,
        );
      }),
    ),
  );

  it.effect("rewinds a captain's conversation although no files were saved", () =>
    story(
      Story.when(Thread.create(captain, { captain: true })),
      Story.when(Thread.send(captain, "ship the release")),
      Story.turnStarts(captain),
      Story.emit(Provider.turnCompleted(captain)),
      Story.when(Thread.send(captain, "hold android")),
      Story.turnStarts(captain),
      Story.emit(Provider.turnCompleted(captain)),
      Story.projection(captain, (projection) => {
        assert.isTrue(projection.checkpoints.every(({ status }) => status === "missing"));
      }),
      Story.when(Thread.rollback(captain, 1, { restoreFiles: false })),
      Story.call(Provider.rollbackThread, { threadId: captain }),
      Story.succeed(Provider.rollbackThread),
      Story.runs(captain, ["completed", "rolled_back"]),
    ),
  );

  it.effect("starts a new thread as a captain", () =>
    story(
      Story.when(Thread.create(captain, { captain: true })),
      Story.when(Thread.send(captain, "ship the release")),
      Story.turnStarts(captain, /^ship the release\n[\s\S]*You are this thread's captain/),
      Story.emit(Provider.turnCompleted(captain)),
      Story.when(Thread.send(captain, "hold android")),
      Story.turnStarts(captain, /^hold android\n\n\[[^[]*\]$/),
    ),
  );

  it.effect(
    "asks a new project's captain to greet the user, with nothing telling it to wait",
    () => {
      const kickoff = projectKickoffMessage(
        {
          commandId: CommandId.make("kickoff"),
          threadId: captain,
          messageId: MessageId.make("kickoff"),
        },
        { slug: "new-project-1", name: "New Project", summary: "", named: false },
      );
      return story(
        Story.when(Thread.create(captain, { captain: true })),
        Story.when(Thread.queue(captain, kickoff.text, { createdBy: "agent" })),
        Story.turnStarts(
          captain,
          /^(?![\s\S]*only for an answer you owe the user)[\s\S]*short, warm, natural welcome[\s\S]*"new-project-1"[\s\S]*You are this thread's captain/,
        ),
        Story.emit(sent("greeting", "Welcome!")),
        Story.emit(Provider.turnCompleted(captain)),
        Story.shell(captain, (shell) => {
          assert.isFalse(shell?.latestRunQuiet ?? false);
        }),
      );
    },
  );

  it.effect(
    "settles a question an older server left open once the user writes anything back",
    () => {
      // Captains now ask in their messages. This is what `message_user` stored before that.
      const asked = (id: string, question: string, choices: ReadonlyArray<string>) =>
        Provider.userInputRequest(captain, {
          id,
          responseMode: "message",
          questions: [
            {
              id: "question",
              header: "Question",
              question,
              options: choices.map((label) => ({ label, description: label })),
            },
          ],
        });
      const asks = (open: boolean) =>
        Story.shell(captain, (shell) => {
          assert.strictEqual(shell?.pendingRuntimeRequest?.kind === "user_input", open);
        });
      return story(
        Story.when(Thread.create(captain, { captain: true })),
        Story.when(Thread.send(captain, "ship the release")),
        Story.turnStarts(captain),
        Story.emit(asked("store", "Which store first?", ["iOS", "Android"])),
        // The captain goes on, and the question outlives its turn.
        asks(true),
        Story.emit(sent("asked", "Both builds are ready.")),
        Story.emit(Provider.turnCompleted(captain, { retainRequests: ["store"] })),
        Story.runs(captain, ["completed"]),
        asks(true),
        // An older client still shows its card.
        Story.when(Thread.answer(captain, "Android")),
        asks(false),
        Story.turnStarts(
          captain,
          /^Which store first\?\nAndroid\n\n\[T3 Code: you are the captain/,
        ),

        Story.emit(asked("announce", "Announce it now?", [])),
        asks(true),
        // A schedule writes in the user's name, but the user has read nothing.
        Story.when(
          Thread.queue(captain, "nightly check", {
            scheduledTaskId: ScheduledTaskId.make("scheduled-task:nightly"),
          }),
        ),
        Story.call(Provider.steerTurn, { threadId: captain, text: /nightly check/ }),
        Story.succeed(Provider.steerTurn),
        Story.emit(Provider.steerUpdated(captain, { status: "completed" })),
        asks(true),
        Story.emit(Provider.turnCompleted(captain)),
        // No agent reads /compact, so it answers nothing.
        Story.when(Thread.send(captain, "/compact")),
        Story.call(Provider.compactThread, { threadId: captain }),
        Story.succeed(Provider.compactThread),
        Story.emit(Provider.turnRunning(captain)),
        Story.emit(Provider.turnCompleted(captain)),
        asks(true),
        Story.when(Thread.send(captain, "wait for the Android build")),
        asks(false),
        Story.turnStarts(captain, /^wait for the Android build\n/),
      );
    },
  );

  it.effect("tells a captain what the user answered in its thread, which goes on with it", () => {
    const worker = Thread.ref("captain-asking-worker");
    const pending = (open: boolean) =>
      Story.shell(worker, (shell) => {
        assert.strictEqual(shell?.pendingRuntimeRequest?.kind === "user_input", open);
      });
    return story(
      Story.when(Thread.create(captain, { captain: true })),
      Story.when(Thread.send(captain, "clean up the branch")),
      Story.turnStarts(
        captain,
        /T3 Code asks them in their Notifications, and they answer in the thread/,
      ),
      Story.when(Thread.delegate(captain, "remove the old exports", { as: worker })),
      Story.turnStarts(worker),
      Story.emit(sent("started", "On it.")),
      Story.emit(Provider.turnCompleted(captain)),
      Story.emit(
        Provider.userInputRequest(worker, {
          id: "exports",
          responseMode: "message",
          questions: [
            {
              id: "question",
              header: "Exports",
              question: "Two apps still use them. Remove them anyway?",
              options: [{ label: "Remove them", description: "Remove them" }],
            },
          ],
        }),
      ),
      pending(true),
      Story.when(Thread.answer(worker, "Remove them")),
      pending(false),
      Story.call(Provider.steerTurn, {
        threadId: worker,
        text: "Two apps still use them. Remove them anyway?\nRemove them",
      }),
      Story.succeed(Provider.steerTurn),
      Story.when(Thread.send(captain, "how is it going?")),
      Story.turnStarts(
        captain,
        /^how is it going\?\n[\s\S]*answered what they asked[\s\S]*Two apps still use them\. Remove them anyway\?\\nRemove them/,
      ),
    );
  });

  it.effect(
    "tells a captain that the user settled a card, but nothing that could be a secret",
    () => {
      const worker = Thread.ref("captain-carded-worker");
      const told = (expected: ReadonlyArray<string>) =>
        Story.projection(captain, ({ turnItems }) => {
          assert.deepStrictEqual(
            turnItems.flatMap((item) =>
              item.type === "system_notice" && item.captainThread?.said !== undefined
                ? [item.captainThread.said]
                : [],
            ),
            expected,
          );
        });
      const asks = (id: string) =>
        Story.emit(
          Provider.userInputRequest(worker, {
            id,
            responseMode: "message",
            questions: [
              {
                id: "question",
                header: "Account",
                question: `Which account for ${id}?`,
                options: [{ label: "The team's", description: "The team's", value: "team" }],
              },
            ],
          }),
        );
      const steered = [
        Story.call(Provider.steerTurn, { threadId: worker }),
        Story.succeed(Provider.steerTurn),
      ] as const;
      return story(
        Story.when(Thread.create(captain, { captain: true })),
        Story.when(Thread.send(captain, "publish the release")),
        Story.turnStarts(captain),
        Story.when(Thread.delegate(captain, "publish it", { as: worker })),
        Story.turnStarts(worker),

        Story.when(Thread.secretCard(worker, "pending")),
        told([]),
        Story.when(Thread.secretCard(worker, "saved")),
        told(["Provided the secret it asked for: npm token"]),
        // The end of the wait closes the card again, which settles nothing new.
        Story.when(Thread.secretCard(worker, "cancelled")),
        told(["Provided the secret it asked for: npm token"]),

        asks("staging"),
        Story.when(
          Thread.respond(worker, "staging", {
            answers: { question: "team" },
            createdBy: "agent",
            answeredBy: { threadId: captain },
          }),
        ),
        ...steered,
        told(["Provided the secret it asked for: npm token"]),
        asks("npm"),
        Story.when(
          Thread.respond(worker, "npm", { answers: { question: "team" }, createdBy: "user" }),
        ),
        ...steered,
        asks("github"),
        Story.when(
          Thread.respond(worker, "github", {
            answers: { question: "use ghp_not_a_real_token" },
            createdBy: "user",
          }),
        ),
        ...steered,
        told([
          "Provided the secret it asked for: npm token",
          "Which account for npm?\nThe team's",
          "Which account for github?\n(answered in the thread)",
        ]),
      );
    },
  );

  it.effect("keeps a captain's status until it clears it or is stopped", () => {
    const status = (expected: string | undefined) =>
      Story.shell(captain, (shell) => {
        assert.strictEqual(shell?.captain?.status, expected);
      });
    return story(
      Story.when(Thread.create(captain, { captain: true })),
      Story.when(Thread.send(captain, "ship the release")),
      Story.turnStarts(captain),
      Story.when(Thread.setStatus(captain, "Building both apps")),
      Story.emit(Provider.turnCompleted(captain)),
      status("Building both apps"),

      Story.when(Thread.send(captain, "how is it going?")),
      Story.turnStarts(captain),
      Story.when(Thread.setStatus(captain, null)),
      status(undefined),
      Story.when(Thread.setStatus(captain, "Uploading both apps")),
      status("Uploading both apps"),
      Story.when(Thread.stop(captain)),
      Story.call(Provider.interruptTurn),
      status(undefined),
      Story.when(Thread.setStatus(captain, "Building both apps")),
      Story.rejected("OrchestratorDispatchError", /without an active captain turn/),
      Story.succeed(Provider.interruptTurn),
      Story.emit(Provider.turnCompleted(captain)),
      status(undefined),
    );
  });

  it.effect("repeats a captain's brief after a compaction dropped it", () =>
    story(
      Story.when(Thread.create(captain, { captain: true })),
      Story.when(Thread.send(captain, "ship the release")),
      Story.turnStarts(captain, /You are this thread's captain/),
      Story.advance("1 second"),
      Story.emit(
        Provider.turnItem(captain, {
          type: "compaction",
          id: "compacted",
          status: "completed",
          driver: ProviderDriverKind.make("codex"),
        }),
      ),
      Story.emit(sent("told", "On it.")),
      Story.emit(Provider.turnCompleted(captain)),
      Story.advance("1 second"),
      Story.when(Thread.send(captain, "and the docs")),
      Story.turnStarts(captain, /^and the docs\n[\s\S]*You are this thread's captain/),
      Story.emit(sent("docs", "Docs too.")),
      Story.emit(Provider.turnCompleted(captain)),
      Story.when(Thread.send(captain, "thanks")),
      Story.turnStarts(captain, /^thanks\n(?![\s\S]*You are this thread's captain)/),
    ),
  );

  it.effect("a conversation that knew the captain hears that the role ended", () => {
    const codexModel = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
    const claudeModel = {
      instanceId: ProviderInstanceId.make("claude"),
      model: "claude-sonnet-4-6",
    };
    const switching = Story.make({
      name: "captain-switch",
      settings: { captainsEnabled: true },
      defaultModel: codexModel,
      providers: { codex: { driver: "codex" }, claude: { driver: "claudeAgent" } },
    });
    const { codex, claude } = switching.providers;
    return switching(
      Story.when(Thread.create(captain, { captain: true })),
      Story.when(Thread.send(captain, "ship the release")),
      Story.turnStarts(captain, /You are this thread's captain/, { provider: codex }),
      Story.emit(sent("ready", "On it.")),
      Story.emit(Provider.turnCompleted(captain)),
      Story.advance("1 minute"),
      Story.when(Thread.captain(captain, false)),
      Story.call(codex.unloadThread, { threadId: captain }),
      Story.succeed(codex.unloadThread),
      Story.when(Thread.switchProvider(captain, claudeModel)),
      Story.when(Thread.send(captain, "thanks")),
      Story.turnStarts(captain, /thanks/, { provider: claude }),
      Story.emit(Provider.turnCompleted(captain)),
      Story.advance("1 minute"),
      Story.when(Thread.switchProvider(captain, codexModel)),
      Story.when(Thread.send(captain, "bye")),
      Story.call(claude.unloadThread, { threadId: captain }),
      Story.succeed(claude.unloadThread),
      Story.turnStarts(captain, /You are no longer a captain/, { provider: codex }),
    );
  });

  it.effect("starts no captain while the lab is off", () =>
    Story.make({ name: "captain-off" })(
      Story.when(Thread.create(captain, { captain: true })),
      Story.rejected("OrchestratorDispatchError", /Captain mode is off/),
    ),
  );

  it.effect("starts workers as ordinary threads", () => {
    const worker = Thread.ref("captain-worker");
    return story(
      Story.runningTurn(captain, "ship the release"),
      Story.emit(Provider.turnCompleted(captain)),
      Story.when(Thread.captain(captain, true)),
      Story.call(Provider.unloadThread, { threadId: captain }),
      Story.succeed(Provider.unloadThread),
      Story.when(Thread.send(captain, "take over the release")),
      Story.turnStarts(captain),
      Story.when(Thread.delegate(captain, "fix the login crash", { as: worker })),
      // A worker that inherited the role would answer into a chat that hides its words.
      Story.turnStarts(worker, /fix the login crash$/),
      Story.shell(worker, (shell) => {
        assert.isNull(shell?.captain ?? null);
      }),
    );
  });

  it.effect("does not replace the session under a running turn", () =>
    story(
      Story.runningTurn(captain, "ship the release"),
      Story.when(Thread.captain(captain, true)),
      Story.rejected("OrchestratorDispatchError", /current turn to finish/),
      Story.runs(captain, ["running"]),
    ),
  );

  describe("moving threads", () => {
    const thread = Thread.ref("moved");
    const runBy = (parentThreadId: string | null) =>
      Story.shell(thread, (shell) => {
        assert.strictEqual(shell?.lineage.parentThreadId ?? null, parentThreadId);
      });
    const markers = (expected: ReadonlyArray<string>) =>
      Story.projection(captain, (projection) => {
        assert.deepStrictEqual(
          projection.turnItems.flatMap((item) =>
            item.type === "system_notice" && item.status !== "cancelled" ? [item.message] : [],
          ),
          expected,
        );
      });
    const startCaptain = [
      Story.when(Thread.create(captain, { captain: true })),
      Story.when(Thread.send(captain, "ship the release")),
      Story.turnStarts(captain),
      Story.emit(sent("ready", "On it.")),
      Story.emit(Provider.turnCompleted(captain)),
    ] as const;

    it.effect("a captain takes over a running thread, hears how it ends, and gives it back", () =>
      story(
        ...startCaptain,
        Story.runningTurn(thread, "fix the login crash"),
        Story.advance("10 seconds"),

        // Nothing starts: the thread goes on and the captain hears about it later.
        Story.when(Thread.moveToCaptain(thread, captain)),
        runBy(captain),
        markers(["Took over thread:moved"]),
        Story.runs(captain, ["completed"]),
        Story.runs(thread, ["running"]),
        Story.shell(captain, (shell) => {
          assert.strictEqual(shell?.runningSubagentCount, 1);
        }),

        Story.emit(Provider.assistantMessage(thread, "The crash is fixed.")),
        Story.emit(Provider.turnCompleted(thread)),
        Story.turnStarts(
          captain,
          /The user assigned these threads to you[\s\S]*"thread:moved" \(threadId `thread:moved`\)/,
        ),
        Story.emit(Provider.turnCompleted(captain)),

        // Later work reports as well, and what the captain already heard is not repeated.
        Story.advance("10 seconds"),
        Story.when(Thread.send(thread, "add a test", { createdBy: "agent" })),
        Story.turnStarts(thread, "add a test"),
        Story.advance("10 seconds"),
        Story.when(Thread.removeFromCaptain(thread)),
        runBy(null),
        markers(["Took over thread:moved", "Gave back thread:moved"]),
        Story.runs(thread, ["completed", "running"]),
        Story.shell(captain, (shell) => {
          assert.strictEqual(shell?.runningSubagentCount ?? 0, 0);
        }),
        Story.emit(Provider.turnCompleted(thread)),
        Story.runs(captain, ["completed", "completed"]),
        Story.when(Thread.send(captain, "what is left?")),
        Story.turnStarts(
          captain,
          /^what is left\?\n(?![\s\S]*assigned these threads to you)[\s\S]*took these threads back/,
        ),
      ),
    );

    it.effect("a captain that had not run yet hears how a thread moved to it ends", () =>
      story(
        Story.when(Thread.create(captain, { captain: true })),
        Story.runningTurn(thread, "fix the login crash"),
        Story.when(Thread.moveToCaptain(thread, captain)),
        Story.when(Thread.send(captain, "watch it")),
        Story.turnStarts(captain, /assigned these threads to you/),
        Story.emit(sent("watching", "Watching it.")),
        Story.emit(Provider.turnCompleted(captain)),
        Story.emit(Provider.assistantMessage(thread, "The crash is fixed.")),
        Story.emit(Provider.turnCompleted(thread)),
        Story.turnStarts(captain, /The crash is fixed/),
      ),
    );

    it.effect.each([{ during: "its first run" }, { during: "no run" }])(
      "Stop during $during is final for a captain that had not run when it took a thread over",
      ({ during }) => {
        const idle = during === "no run";
        const end = Story.emit(Provider.turnCompleted(captain));
        return story(
          Story.when(Thread.create(captain, { captain: true })),
          Story.runningTurn(thread, "fix the login crash"),
          Story.when(Thread.moveToCaptain(thread, captain)),
          Story.when(Thread.send(captain, "watch it")),
          Story.turnStarts(captain, /assigned these threads to you/),
          Story.emit(sent("watching", "Watching it.")),
          ...(idle ? [end] : []),
          Story.when(Thread.stop(captain)),
          Story.call(Provider.interruptTurn, { threadId: captain }),
          Story.succeed(Provider.interruptTurn),
          ...(idle ? [] : [Story.emit(Provider.turnInterrupted(captain))]),
          Story.call(Provider.interruptTurn, { threadId: thread }),
          Story.succeed(Provider.interruptTurn),
          Story.emit(Provider.turnInterrupted(thread)),
          Story.runs(thread, ["interrupted"]),
          Story.runs(captain, [idle ? "completed" : "interrupted"]),
        );
      },
    );

    it.effect("another agent's work in a moved thread does not wake the captain", () =>
      story(
        ...startCaptain,
        Story.runningTurn(thread, "fix the login crash"),
        Story.emit(Provider.turnCompleted(thread)),
        Story.advance("10 seconds"),
        Story.when(Thread.moveToCaptain(thread, captain)),
        Story.when(
          Thread.send(thread, "peer check", {
            createdBy: "agent",
            creationSource: "mcp",
            senderThreadId: Thread.ref("peer"),
          }),
        ),
        Story.turnStarts(thread, /peer check/),
        Story.emit(Provider.turnCompleted(thread)),
        Story.runs(captain, ["completed"]),
      ),
    );

    it.effect("a thread moved to a captain that is stopping goes on", () =>
      story(
        ...startCaptain,
        Story.when(Thread.send(captain, "and the docs")),
        Story.turnStarts(captain),
        Story.runningTurn(thread, "fix the login crash"),
        Story.when(Thread.stop(captain)),
        Story.call(Provider.interruptTurn, { threadId: captain }),
        Story.advance("1 second"),
        Story.when(Thread.moveToCaptain(thread, captain)),
        Story.succeed(Provider.interruptTurn),
        Story.advance("10 seconds"),
        Story.runs(captain, ["completed", "interrupted"]),
        runBy(captain),
        Story.runs(thread, ["running"]),
      ),
    );

    it.effect("an undone move leaves no trace in the captain's chat", () =>
      story(
        ...startCaptain,
        Story.runningTurn(thread, "fix the login crash"),
        Story.emit(Provider.turnCompleted(thread)),
        Story.advance("10 seconds"),
        Story.when(Thread.moveToCaptain(thread, captain)),
        markers(["Took over thread:moved"]),
        Story.when(Thread.removeFromCaptain(thread)),
        markers([]),
        runBy(null),
        Story.when(Thread.send(captain, "hi")),
        Story.turnStarts(captain, /^hi\n\n\[[^[]*\]$/),
      ),
    );

    it.effect("taking a thread back drops the result its captain has yet to hear", () =>
      story(
        ...startCaptain,
        Story.runningTurn(thread, "fix the login crash"),
        Story.when(Thread.moveToCaptain(thread, captain)),
        Story.when(Thread.send(captain, "write the notes")),
        Story.turnStarts(captain),
        // The captain is busy, so the wake waits for its turn to end.
        Story.emit(Provider.turnCompleted(thread)),
        Story.call(Provider.steerTurn, { threadId: captain }),
        Story.fail(Provider.steerTurn, Provider.steerDeclined()),
        Story.runs(captain, ["completed", "running", "queued"]),
        Story.when(Thread.removeFromCaptain(thread)),
        Story.emit(Provider.turnCompleted(captain)),
        Story.runs(captain, ["completed", "completed", "cancelled"]),
      ),
    );

    it.effect("taking a thread back mid-delivery keeps the captain's records its own", () => {
      const other = Thread.ref("moved-too");
      return story(
        ...startCaptain,
        Story.runningTurn(thread, "fix the login crash"),
        Story.runningTurn(other, "update the docs"),
        Story.when(Thread.moveToCaptain(thread, captain)),
        Story.when(Thread.moveToCaptain(other, captain)),
        Story.when(Thread.send(captain, "what is next?")),
        Story.turnStarts(captain),
        Story.emit(Provider.assistantMessage(thread, "CRASH_FIXED")),
        Story.emit(Provider.turnCompleted(thread)),
        // The result joined the captain's running turn, and is not read yet.
        Story.call(Provider.steerTurn, { threadId: captain, text: /CRASH_FIXED/ }),
        Story.emit(Provider.assistantMessage(other, "DOCS_UPDATED")),
        Story.emit(Provider.turnCompleted(other)),
        Story.when(Thread.removeFromCaptain(thread)),
        Story.succeed(Provider.steerTurn),
        Story.call(Provider.steerTurn, { threadId: captain, text: /DOCS_UPDATED/ }),
        Story.succeed(Provider.steerTurn),
        Story.projection(thread, ({ runs }) => assert.lengthOf(runs, 1)),
      );
    });

    it.effect("a thread keeps running its own subagents under a captain", () => {
      const worker = Thread.ref("moved-worker");
      return story(
        ...startCaptain,
        Story.runningTurn(thread, "fix the login crash"),
        Story.when(Thread.moveToCaptain(thread, captain)),
        Story.when(Thread.delegate(thread, "find the cause", { as: worker })),
        Story.turnStarts(worker),
        Story.emit(Provider.turnCompleted(thread)),
        Story.emit(Provider.assistantMessage(worker, "A null token.")),
        Story.emit(Provider.turnCompleted(worker)),
        // Its subagent reports to it, not to the captain.
        Story.turnStarts(thread, /A null token/),
        Story.runs(captain, ["completed"]),
        Story.projection(worker, ({ thread }) => assert.isNull(thread.takenOver ?? null)),
      );
    });

    it.effect("a captain hears of a thread that waited for its subagent when it moved", () => {
      const worker = Thread.ref("moved-worker");
      return story(
        ...startCaptain,
        Story.runningTurn(thread, "fix the login crash"),
        Story.when(Thread.delegate(thread, "find the cause", { as: worker })),
        Story.turnStarts(worker),
        Story.emit(Provider.turnCompleted(thread)),
        Story.when(Thread.moveToCaptain(thread, captain)),
        Story.shell(captain, (shell) => {
          assert.strictEqual(shell?.runningSubagentCount, 1);
        }),
        Story.emit(Provider.assistantMessage(worker, "A null token.")),
        Story.emit(Provider.turnCompleted(worker)),
        Story.turnStarts(thread, /A null token/),
        Story.emit(Provider.assistantMessage(thread, "The crash is fixed.")),
        Story.emit(Provider.turnCompleted(thread)),
        Story.turnStarts(captain, /The crash is fixed/),
      );
    });

    it.effect("a provider's own subagent does not report to the captain on its own", () => {
      const native = Thread.ref("native");
      return story(
        ...startCaptain,
        Story.runningTurn(thread, "fix the login crash"),
        Story.emit(Provider.nativeChild(thread, { child: native, status: "running" })),
        Story.emit(Provider.assistantMessage(thread, "An agent looks for the cause.")),
        Story.emit(Provider.turnCompleted(thread)),
        Story.when(Thread.moveToCaptain(thread, captain)),
        // The thread's next turn, which its provider starts, is what the captain hears of.
        Story.emit(Provider.nativeChild(thread, { child: native, status: "completed" })),
        Story.advance("1 minute"),
        Story.runs(captain, ["completed"]),
      );
    });

    it.effect("a captain hears what a schedule found in a thread it took over", () => {
      const nightly = { scheduledTaskId: ScheduledTaskId.make("scheduled-task:nightly") };
      return story(
        ...startCaptain,
        Story.runningTurn(thread, "fix the login crash"),
        Story.emit(Provider.turnCompleted(thread)),
        Story.advance("10 seconds"),
        Story.when(Thread.moveToCaptain(thread, captain)),
        Story.when(Thread.send(thread, "is main green?", nightly)),
        Story.turnStarts(thread, /is main green/),
        Story.emit(Provider.turnCompleted(thread)),
        // A check that found nothing wakes nobody.
        Story.runs(captain, ["completed"]),
        Story.when(Thread.send(thread, "and now?", nightly)),
        Story.turnStarts(thread, /and now/),
        Story.emit(Provider.assistantMessage(thread, "The login test fails on main.")),
        Story.emit(Provider.turnCompleted(thread)),
        Story.turnStarts(captain, /The login test fails on main/),
      );
    });

    it.effect(
      "Stop reaches work under a thread that was idle when the captain took it over",
      () => {
        const worker = Thread.ref("moved-worker");
        return story(
          ...startCaptain,
          Story.runningTurn(thread, "fix the login crash"),
          Story.when(Thread.delegate(thread, "find the cause", { as: worker })),
          Story.turnStarts(worker),
          Story.emit(Provider.turnCompleted(thread)),
          Story.when(Thread.moveToCaptain(thread, captain)),
          Story.when(Thread.stop(captain)),
          Story.call(Provider.interruptTurn, { threadId: captain }),
          Story.succeed(Provider.interruptTurn),
          Story.call(Provider.interruptTurn, { threadId: worker }),
          Story.succeed(Provider.interruptTurn),
          Story.emit(Provider.turnInterrupted(worker)),
          Story.call(Provider.interruptTurn, { threadId: thread }),
          Story.succeed(Provider.interruptTurn),
          Story.runs(worker, ["interrupted"]),
        );
      },
    );

    it.effect("deleting a captain keeps the threads it took over", () => {
      const worker = Thread.ref("captain-worker");
      return story(
        ...startCaptain,
        Story.runningTurn(thread, "fix the login crash"),
        Story.when(Thread.moveToCaptain(thread, captain)),
        Story.when(Thread.send(captain, "write the notes")),
        Story.turnStarts(captain),
        Story.when(Thread.delegate(captain, "draft them", { as: worker })),
        Story.turnStarts(worker),
        Story.when(Thread.delete(captain)),
        Story.call(Provider.unloadThread, { threadId: worker }),
        Story.succeed(Provider.unloadThread),
        Story.call(Provider.unloadThread, { threadId: captain }),
        Story.succeed(Provider.unloadThread),
        Story.call(Provider.unloadThread, { threadId: worker }),
        Story.succeed(Provider.unloadThread),
        Story.projection(worker, ({ thread }) => assert.isNotNull(thread.deletedAt)),
        runBy(null),
        Story.runs(thread, ["running"]),
      );
    });

    it.effect("archiving a captain gives back the threads it took over", () =>
      story(
        ...startCaptain,
        Story.runningTurn(thread, "fix the login crash"),
        Story.emit(Provider.turnCompleted(thread)),
        Story.advance("10 seconds"),
        Story.when(Thread.moveToCaptain(thread, captain)),
        Story.when(Thread.send(captain, "what is left?")),
        Story.turnStarts(captain, /assigned these threads to you/),
        Story.emit(sent("left", "Nothing.")),
        Story.emit(Provider.turnCompleted(captain)),
        Story.when(Thread.archive(captain)),
        Story.call(Provider.unloadThread, { threadId: captain }),
        Story.succeed(Provider.unloadThread),
        runBy(null),
        Story.projection(thread, ({ thread }) => assert.isNull(thread.archivedAt)),
        markers(["Took over thread:moved", "Gave back thread:moved"]),
        Story.when(Thread.unarchive(captain)),
        runBy(null),
        Story.when(Thread.send(captain, "hi")),
        Story.turnStarts(captain, /took these threads back/),
      ),
    );

    it.effect("a captain that continues on another machine gives back its threads", () =>
      story(
        ...startCaptain,
        Story.runningTurn(thread, "fix the login crash"),
        Story.emit(Provider.turnCompleted(thread)),
        Story.advance("10 seconds"),
        Story.when(Thread.moveToCaptain(thread, captain)),
        Story.when(Thread.send(thread, "write the notes")),
        Story.turnStarts(thread),
        Story.when(Thread.movedAway(captain)),
        runBy(null),
        Story.shell(captain, (shell) => {
          assert.isUndefined(shell?.runningSubagentCount);
        }),
      ),
    );

    it.effect("a captain hears once from a thread that sees its pull request through", () => {
      const worker = Thread.ref("captain-worker");
      return story(
        ...startCaptain,
        Story.when(Thread.send(captain, "fix the login crash")),
        Story.turnStarts(captain),
        Story.when(Thread.delegate(captain, "fix it", { as: worker })),
        Story.turnStarts(worker),
        Story.emit(sent("started", "On it.")),
        Story.emit(Provider.turnCompleted(captain)),
        Story.emit(Provider.assistantMessage(worker, "Fixed locally.")),
        Story.emit(Provider.turnCompleted(worker)),
        Story.turnStarts(captain, /Fixed locally/),
        Story.emit(Provider.turnCompleted(captain)),
        Story.advance("10 seconds"),

        // The thread gets more work, opens a pull request and waits for its checks.
        Story.when(
          Thread.send(worker, "open a PR", {
            createdBy: "agent",
            creationSource: "mcp",
            senderThreadId: captain,
          }),
        ),
        Story.turnStarts(worker, /open a PR/),
        Story.when(Thread.watchPr(worker, 7)),
        Story.emit(Provider.assistantMessage(worker, "Opened #7, waiting on its checks.")),
        Story.emit(Provider.turnCompleted(worker)),
        Story.advance("10 seconds"),
        Story.when(
          Thread.prNews(worker, 7, "CI failed on #7", { outcome: "failed", checksPending: true }),
        ),
        Story.turnStarts(worker, /CI failed/),
        Story.emit(Provider.assistantMessage(worker, "Fixed the test.")),
        Story.emit(Provider.turnCompleted(worker)),
        Story.advance("10 seconds"),
        Story.runs(captain, ["completed", "completed", "completed"]),
        Story.when(
          Thread.prNews(worker, 7, "CI passed on #7", { outcome: "updated", checksPending: false }),
        ),
        Story.turnStarts(worker, /CI passed/),
        Story.runs(captain, ["completed", "completed", "completed"]),
        Story.emit(Provider.assistantMessage(worker, "#7 is ready to merge.")),
        Story.emit(Provider.turnCompleted(worker)),
        Story.turnStarts(captain, /#7 is ready to merge/),
        Story.emit(Provider.turnCompleted(captain)),
        Story.advance("10 seconds"),

        // Trouble after the thread reported is news of its own.
        Story.when(
          Thread.prNews(worker, 7, "CI failed again on #7", {
            outcome: "failed",
            checksPending: false,
          }),
        ),
        Story.turnStarts(worker, /CI failed again/),
        Story.emit(Provider.assistantMessage(worker, "main broke #7.")),
        Story.emit(Provider.turnCompleted(worker)),
        Story.turnStarts(captain, /main broke #7/),
        Story.emit(Provider.turnCompleted(captain)),
        Story.advance("10 seconds"),
        Story.when(
          Thread.prNews(worker, 7, "New review on #7", {
            outcome: "updated",
            checksPending: false,
          }),
        ),
        Story.turnStarts(worker, /New review/),
        Story.emit(Provider.assistantMessage(worker, "The review asks for a rewrite.")),
        Story.emit(Provider.turnCompleted(worker)),
        Story.turnStarts(captain, /asks for a rewrite/),
      );
    });

    for (const [name, leave] of [
      ["archived", Thread.archive],
      ["settled", Thread.settle],
    ] as const) {
      it.effect(
        `the threads of a captain that is ${name} stop watching their pull requests`,
        () => {
          const worker = Thread.ref("captain-worker");
          return story(
            ...startCaptain,
            Story.when(Thread.send(captain, "fix the login crash")),
            Story.turnStarts(captain),
            Story.when(Thread.delegate(captain, "fix it and open a PR", { as: worker })),
            Story.turnStarts(worker),
            Story.emit(sent("started", "On it.")),
            Story.emit(Provider.turnCompleted(captain)),
            Story.when(Thread.watchPr(worker, 7)),
            Story.emit(Provider.assistantMessage(worker, "Opened #7, waiting on its checks.")),
            Story.emit(Provider.turnCompleted(worker)),
            Story.advance("10 seconds"),
            Story.when(leave(captain)),
            Story.call(Provider.unloadThread, { threadId: captain }),
            Story.succeed(Provider.unloadThread),
            Story.advance("10 seconds"),
            Story.projection(worker, ({ thread }) =>
              assert.isUndefined(thread.pullRequests?.[0]?.watch),
            ),
            // Nothing wakes the captain about the watch that ended.
            Story.runs(captain, ["completed", "completed"]),
            Story.when(Thread.watchPr(worker, 7)),
            Story.rejected("OrchestratorDispatchError", /settled or archived/),
          );
        },
      );
    }

    it.effect("a captain hears what the user wrote straight to its thread", () =>
      story(
        ...startCaptain,
        Story.runningTurn(thread, "fix the login crash"),
        Story.when(Thread.moveToCaptain(thread, captain)),
        // It joins the running turn, which the captain is not told of on its own.
        Story.when(Thread.steer(thread, "leave the signup page alone")),
        Story.call(Provider.steerTurn, { threadId: thread, text: "leave the signup page alone" }),
        Story.succeed(Provider.steerTurn),
        Story.emit(Provider.steerUpdated(thread, { status: "completed" })),
        Story.runs(captain, ["completed"]),
        Story.emit(Provider.turnCompleted(thread)),
        Story.turnStarts(
          captain,
          /wrote straight to threads you run[\s\S]*"thread:moved" \(threadId `thread:moved`\): "leave the signup page alone"/,
        ),
        Story.emit(Provider.turnCompleted(captain)),
        Story.when(Thread.send(captain, "thanks")),
        Story.turnStarts(captain, /^thanks\n(?![\s\S]*wrote straight to)/),
      ),
    );

    it.effect("a resumed captain still hears what happened to its threads", () =>
      story(
        ...startCaptain,
        Story.runningTurn(thread, "fix the login crash"),
        Story.when(Thread.send(captain, "what is next?")),
        Story.turnStarts(captain),
        Story.emit(Provider.turnInterrupted(captain)),
        Story.when(Thread.moveToCaptain(thread, captain)),
        Story.when(Thread.continue(captain)),
        Story.turnStarts(
          captain,
          /^Continue where you left off\.\n[\s\S]*assigned these threads to you/,
        ),
      ),
    );

    it.effect("a thread the captain started becomes the user's own", () => {
      const worker = Thread.ref("captain-worker");
      return story(
        ...startCaptain,
        Story.when(Thread.send(captain, "write the notes")),
        Story.turnStarts(captain),
        Story.when(Thread.delegate(captain, "draft them", { as: worker })),
        Story.turnStarts(worker),
        Story.emit(Provider.turnCompleted(captain)),
        Story.when(Thread.removeFromCaptain(worker)),
        Story.when(Thread.stop(captain)),
        Story.runs(worker, ["running"]),
        Story.emit(Provider.turnCompleted(worker)),
        Story.runs(captain, ["completed", "completed"]),
        Story.when(Thread.moveToCaptain(worker, captain)),
        Story.when(Thread.captain(captain, false)),
        Story.call(Provider.unloadThread, { threadId: captain }),
        Story.succeed(Provider.unloadThread),
        Story.shell(worker, (shell) => {
          assert.isNull(shell?.lineage.parentThreadId ?? null);
        }),
      );
    });

    it.effect("moves only ordinary threads, and only to captains", () =>
      story(
        ...startCaptain,
        Story.runningTurn(thread, "fix the login crash"),
        Story.when(Thread.moveToCaptain(captain, thread)),
        Story.rejected("OrchestratorDispatchError", /is not a captain/),
        Story.when(Thread.moveToCaptain(captain, captain)),
        Story.rejected("OrchestratorDispatchError", /cannot run another captain/),
        Story.when(Thread.removeFromCaptain(thread)),
        Story.rejected("OrchestratorDispatchError", /No captain runs this thread/),
        Story.when(Thread.moveToCaptain(thread, captain)),
        Story.when(Thread.moveToCaptain(thread, captain)),
        Story.rejected("OrchestratorDispatchError", /already runs this thread/),
      ),
    );

    describe("from one captain to another", () => {
      const next = Thread.ref("next-captain");
      const worker = Thread.ref("captain-worker");
      const workerRunBy = (parentThreadId: string | null) =>
        Story.shell(worker, (shell) => {
          assert.strictEqual(shell?.lineage.parentThreadId ?? null, parentThreadId);
        });
      const startBoth = [
        ...startCaptain,
        Story.when(Thread.create(next, { captain: true })),
        Story.when(Thread.send(next, "run the other project")),
        Story.turnStarts(next),
        Story.emit(sent("next-ready", "Ready.", next)),
        Story.emit(Provider.turnCompleted(next)),
        Story.when(Thread.send(captain, "write the notes")),
        Story.turnStarts(captain),
        Story.when(Thread.delegate(captain, "draft them", { as: worker })),
        Story.turnStarts(worker),
        Story.advance("10 seconds"),
      ] as const;

      it.effect("a running worker reports to the new captain alone, and can move back", () =>
        story(
          ...startBoth,
          Story.emit(Provider.turnCompleted(captain)),
          Story.when(Thread.moveToCaptain(worker, next, captain)),
          workerRunBy(next),
          Story.runs(worker, ["running"]),
          Story.shell(captain, (shell) => {
            assert.strictEqual(shell?.runningSubagentCount ?? 0, 0);
          }),
          Story.shell(next, (shell) => {
            assert.strictEqual(shell?.runningSubagentCount, 1);
          }),
          // Stopping the captain that lost it no longer reaches it.
          Story.when(Thread.stop(captain)),
          Story.runs(worker, ["running"]),
          Story.emit(Provider.assistantMessage(worker, "NOTES_DRAFTED")),
          Story.emit(Provider.turnCompleted(worker)),
          Story.turnStarts(next, /NOTES_DRAFTED[\s\S]*assigned these threads to you/),
          Story.emit(Provider.turnCompleted(next)),
          Story.runs(captain, ["completed", "completed"]),
          Story.when(Thread.send(captain, "what is left?")),
          Story.turnStarts(captain, /moved them to another captain/),
          Story.emit(Provider.turnCompleted(captain)),
          Story.when(Thread.send(captain, "thanks")),
          Story.turnStarts(captain, /^thanks\n(?![\s\S]*another captain)/),
          Story.emit(Provider.turnCompleted(captain)),

          Story.advance("10 seconds"),
          Story.when(Thread.moveToCaptain(worker, captain, next)),
          workerRunBy(captain),
          Story.runs(next, ["completed", "completed"]),
          Story.when(Thread.send(worker, "shorten them")),
          Story.turnStarts(worker),
          Story.emit(Provider.assistantMessage(worker, "NOTES_SHORTER")),
          Story.emit(Provider.turnCompleted(worker)),
          Story.turnStarts(captain, /NOTES_SHORTER/),
          Story.runs(next, ["completed", "completed"]),
          Story.when(Thread.removeFromCaptain(worker)),
          workerRunBy(null),
        ),
      );

      it.effect("a result the old captain has yet to hear goes to the new one", () =>
        story(
          ...startBoth,
          Story.emit(Provider.assistantMessage(worker, "NOTES_DRAFTED")),
          Story.emit(Provider.turnCompleted(worker)),
          // The captain is busy, so the result waits for its turn to end.
          Story.call(Provider.steerTurn, { threadId: captain }),
          Story.fail(Provider.steerTurn, Provider.steerDeclined()),
          Story.runs(captain, ["completed", "running", "queued"]),
          Story.when(Thread.moveToCaptain(worker, next, captain)),
          Story.turnStarts(next, /NOTES_DRAFTED/),
          Story.emit(Provider.turnCompleted(captain)),
          Story.runs(captain, ["completed", "completed", "cancelled"]),
          Story.runs(worker, ["completed"]),
        ),
      );

      it.effect("a result the old captain heard is not told twice", () =>
        story(
          ...startBoth,
          Story.emit(Provider.turnCompleted(captain)),
          Story.emit(Provider.turnCompleted(worker)),
          Story.turnStarts(captain),
          Story.emit(Provider.turnCompleted(captain)),
          Story.when(Thread.moveToCaptain(worker, next, captain)),
          workerRunBy(next),
          Story.runs(next, ["completed"]),
        ),
      );

      it.effect("its own workers go along, and cannot leave it for a captain", () => {
        const nested = Thread.ref("nested-worker");
        return story(
          ...startBoth,
          Story.when(Thread.delegate(worker, "find the facts", { as: nested })),
          Story.turnStarts(nested),
          Story.emit(Provider.turnCompleted(captain)),
          Story.when(Thread.moveToCaptain(nested, next)),
          Story.rejected("OrchestratorDispatchError", /not a captain\. Move that thread instead/),
          Story.when(Thread.moveToCaptain(worker, next, captain)),
          Story.shell(nested, (shell) => {
            assert.strictEqual(shell?.lineage.rootThreadId, next);
          }),
          Story.when(Thread.delete(captain)),
          Story.call(Provider.unloadThread, { threadId: captain }),
          Story.succeed(Provider.unloadThread),
          Story.runs(worker, ["running"]),
          Story.runs(nested, ["running"]),
          Story.when(Thread.stop(next)),
          Story.call(Provider.interruptTurn, { threadId: next }),
          Story.succeed(Provider.interruptTurn),
          Story.call(Provider.interruptTurn, { threadId: nested }),
          Story.succeed(Provider.interruptTurn),
          Story.emit(Provider.turnInterrupted(nested)),
          Story.call(Provider.interruptTurn, { threadId: worker }),
          Story.succeed(Provider.interruptTurn),
        );
      });

      it.effect("only a caller that saw who runs the worker can move it", () =>
        story(
          ...startBoth,
          Story.when(Thread.moveToCaptain(worker, next)),
          Story.rejected("OrchestratorDispatchError", /Another captain runs this thread now/),
          Story.when(Thread.moveToCaptain(worker, next, captain)),
          // The other captain reached for it at the same time and lost.
          Story.when(Thread.moveToCaptain(worker, captain, captain)),
          Story.rejected("OrchestratorDispatchError", /Another captain runs this thread now/),
          workerRunBy(next),
          Story.when(Thread.removeFromCaptain(worker)),
          Story.when(Thread.moveToCaptain(worker, captain, next)),
          Story.rejected("OrchestratorDispatchError", /no longer runs this thread/),
        ),
      );

      it.effect("a moved worker continues after a restart and reports to the new captain", () =>
        Story.make({
          name: "captain-restart",
          settings: { captainsEnabled: true },
          continueThreadsAfterServerUpdate: true,
        })(
          ...startBoth,
          Story.emit(Provider.turnCompleted(captain)),
          Story.when(Thread.moveToCaptain(worker, next, captain)),
          Story.reconcile("startup"),
          Story.turnStarts(worker),
          Story.emit(Provider.assistantMessage(worker, "NOTES_DRAFTED")),
          Story.emit(Provider.turnCompleted(worker)),
          Story.turnStarts(next, /NOTES_DRAFTED/),
          Story.runs(captain, ["completed", "completed"]),
        ),
      );
    });
  });
});
