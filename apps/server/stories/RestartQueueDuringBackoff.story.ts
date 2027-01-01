import { it } from "@effect/vitest";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

it.effect("a message queued during restart backoff carries the refused restart instruction", () => {
  const story = Story.make({
    name: "restart-queue-during-backoff",
    continueThreadsAfterServerUpdate: true,
  });
  const thread = Thread.ref("restart-queue");
  return story(
    Story.runningTurn(thread, "Fix the parser"),
    Story.reconcile("startup"),
    Story.call(Provider.startTurn, { threadId: thread, text: /^T3 Code restarted\./ }),
    Story.fail(
      Provider.startTurn,
      Provider.startError("Session busy", { refusedBeforePrompt: true }),
    ),
    Story.runs(thread, ["cancelled", "failed"]),
    Story.when(Thread.queue(thread, "Check the grammar too")),
    Story.when(Thread.queue(thread, "Run the tests last")),
    Story.turnStarts(thread, /T3 Code restarted\.[^]*Check the grammar too$/),
    Story.emit(Provider.turnCompleted(thread)),
    Story.turnStarts(thread, "Run the tests last"),
    Story.emit(Provider.turnCompleted(thread)),
  );
});
