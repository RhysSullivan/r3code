import { it } from "@effect/vitest";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

// The request went out. Timing out tells us nothing about whether Codex took it.
const unansweredStart = () =>
  Story.fail(
    Provider.startTurn,
    Provider.startError(
      Object.assign(new Error("Codex app-server did not answer turn/start within 10 minutes."), {
        _tag: "CodexAppServerUnresponsiveError",
        method: "turn/start",
      }),
    ),
  );

it.effect("a restart prompt is not repeated on an unanswered turn/start", () => {
  const story = Story.make({
    name: "unanswered-restart",
    continueThreadsAfterServerUpdate: true,
  });
  const thread = Thread.ref("unanswered-restart");
  return story(
    Story.runningTurn(thread, "Finish the order"),
    Story.reconcile("startup"),
    Story.call(Provider.startTurn, { threadId: thread, text: /^T3 Code restarted\./ }),
    unansweredStart(),
    Story.runs(thread, ["cancelled", "failed"]),
    Story.advance("61 seconds"),
    Story.runs(thread, ["cancelled", "failed"]),
  );
});

it.effect("a delegated result is not repeated on an unanswered turn/start", () => {
  const story = Story.make({ name: "unanswered-completion" });
  const parent = Thread.ref("parent");
  const child = Thread.ref("child");
  return story(
    Story.runningTurn(parent, "Delegate work"),
    Story.when(Thread.delegate(parent, "Run checks", { as: child, completionWake: "always" })),
    Story.turnStarts(child, /Run checks/),
    Story.emit(Provider.turnCompleted(parent)),
    Story.emit(Provider.assistantMessage(child, "CHECKS_PASSED")),
    Story.emit(Provider.turnCompleted(child)),
    Story.call(Provider.startTurn, { threadId: parent, text: /CHECKS_PASSED/ }),
    unansweredStart(),
    Story.runs(parent, ["completed", "failed"]),
    Story.advance("5 seconds"),
    Story.runs(parent, ["completed", "failed"]),
  );
});
