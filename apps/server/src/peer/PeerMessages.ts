import {
  type OrchestratorMcpFailure,
  OrchestratorMcpThreadSendResult,
} from "@t3tools/contracts/orchestratorMcp";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { AttachmentToolkit } from "../mcp/toolkits/attachment/tools.ts";
import type { LinkedMessage } from "./linkedMessage.ts";
import * as PeerAttachments from "./PeerAttachments.ts";
import * as PeerMcpClient from "./PeerMcpClient.ts";

export class PeerMessages extends Context.Service<
  PeerMessages,
  {
    readonly send: (message: LinkedMessage) => Effect.Effect<void, OrchestratorMcpFailure>;
  }
>()("t3/peer/PeerMessages") {}

const make = Effect.gen(function* () {
  const peers = yield* PeerMcpClient.PeerMcpClient;
  const carryAttachments = yield* PeerAttachments.make;
  const send: PeerMessages["Service"]["send"] = Effect.fn("PeerMessages.send")(function* ({
    key,
    environmentId,
    threadId,
    text,
    limits,
    sender,
    attached,
  }) {
    const call = { environmentId, limits, ...(sender === undefined ? {} : { sender }) };
    if (attached !== undefined && attached.attachments.length > 0) {
      const { attachments } = yield* carryAttachments(call, {
        message: undefined,
        attachments: attached.attachments,
        key,
        callerId: attached.threadId,
      });
      const tool = AttachmentToolkit.tools.t3_thread_send_attachments;
      return yield* Effect.asVoid(
        peers.call({
          ...call,
          tool: tool.name,
          arguments: { threadId, message: text, attachments, clientRequestId: key },
          success: tool.successSchema,
        }),
      );
    }
    const sendAs = (mode: "auto" | "queue", clientRequestId: string) =>
      peers.call({
        ...call,
        tool: "t3_thread_send",
        arguments: { threadId, message: text, mode, clientRequestId },
        success: OrchestratorMcpThreadSendResult,
      });
    yield* sendAs("auto", key).pipe(
      // A thread that waits on a question takes only what is for later. One that is gone by now
      // may have taken it that way before.
      Effect.catchIf(
        ({ code, alreadyArrived }) =>
          !alreadyArrived && (code === "thread_not_sendable" || code === "thread_not_found"),
        () => sendAs("queue", `${key}:queued`),
      ),
      Effect.catchIf(
        ({ alreadyArrived }) => alreadyArrived === true,
        () => Effect.void,
      ),
    );
  });
  return PeerMessages.of({ send });
});

export const layer = Layer.effect(PeerMessages, make);
