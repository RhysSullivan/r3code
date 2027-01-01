import { it } from "@effect/vitest";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

it.effect("a message the provider took is not sent again after a restart", () => {
  const story = Story.make({
    name: "accepted-turn-restart",
    continueThreadsAfterServerUpdate: true,
  });
  const thread = Thread.ref("accepted-turn");
  return story(
    Story.when(Thread.create(thread)),
    Story.when(Thread.send(thread, "Submit the order")),
    Story.call(Provider.startTurn, { threadId: thread, text: "Submit the order" }),
    Story.succeed(Provider.startTurn),
    // The provider accepted the send, but its first turnRunning event has not reached T3.
    Story.reconcile("startup"),
    Story.turnStarts(thread, /^T3 Code restarted\.(?![^]*Submit the order)/),
    Story.emit(Provider.turnCompleted(thread)),
  );
});
