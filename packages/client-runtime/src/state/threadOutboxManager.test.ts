import { createWaitingMessages } from "./waitingMessages.ts";
import { withdrawWaitingMessage } from "./messageSendAttempts.ts";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "@effect/vitest";
import { EnvironmentNotRegisteredError } from "@t3tools/client-runtime/connection";
import { isTransportConnectionErrorMessage } from "@t3tools/client-runtime/errors";
import { EnvironmentRpcUnavailableError } from "@t3tools/client-runtime/rpc";
import { EnvironmentAuthorizationError } from "@t3tools/contracts/auth";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { OrchestrationDispatchCommandError } from "@t3tools/contracts/orchestrationDispatch";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { mSource } from "gt-i18n";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as RpcClientError from "effect/rpc/RpcClientError";
import * as Socket from "effect/socket/Socket";
import {
  decodeQueuedThreadMessage,
  encodeQueuedThreadMessage,
  isQueuedThreadCreationSendable,
  resolveThreadOutboxDeliveryAction,
  resolveThreadOutboxDispatchStep,
  resolveThreadOutboxFailureAction,
  resolveQueuedThreadSettings,
  shouldRetryThreadOutboxDelivery,
  type QueuedThreadMessage,
} from "./threadOutboxModel.ts";
import { createThreadOutboxManager, ThreadOutboxManagerError } from "./threadOutboxManager.ts";
import type { ThreadOutboxStorage } from "./threadOutboxManager.ts";

function queuedMessage(input: {
  readonly environmentId?: string;
  readonly threadId?: string;
  readonly messageId: string;
  readonly createdAt: string;
}): QueuedThreadMessage {
  return {
    environmentId: EnvironmentId.make(input.environmentId ?? "environment-1"),
    threadId: ThreadId.make(input.threadId ?? "thread-1"),
    messageId: MessageId.make(input.messageId),
    commandId: CommandId.make(`command-${input.messageId}`),
    text: input.messageId,
    attachments: [],
    createdAt: input.createdAt,
  };
}

describe("thread outbox", () => {
  // regression: #29729 Cursor runs its own Fast default when the turn carries no fastMode
  it("sends the Fast off the picker shows for a model without a Fast selection", () => {
    const cursor = { instanceId: ProviderInstanceId.make("cursor"), model: "composer-2.5" };
    const providers = [
      {
        instanceId: cursor.instanceId,
        showInteractionModeToggle: true,
        models: [
          {
            slug: cursor.model,
            capabilities: {
              optionDescriptors: [
                { id: "fastMode", label: "Fast", type: "boolean", currentValue: true } as const,
              ],
            },
          },
        ],
      },
    ];
    const thread = {
      modelSelection: cursor,
      runtimeMode: "full-access",
      interactionMode: "default",
    } as const;
    const message = queuedMessage({ messageId: "fast", createdAt: "2026-11-03T10:00:00.000Z" });
    const fastOn = { ...cursor, options: [{ id: "fastMode", value: true }] };

    expect(resolveQueuedThreadSettings(message, thread, providers).modelSelection.options).toEqual([
      { id: "fastMode", value: false },
    ]);
    expect(
      resolveQueuedThreadSettings({ ...message, modelSelection: fastOn }, thread, providers)
        .modelSelection,
    ).toEqual(fastOn);
  });

  it("keeps atom state aligned with durable writes and removals", async () => {
    const registry = AtomRegistry.make();
    const stored = new Map<MessageId, QueuedThreadMessage>();
    const removalCause = new Error("remove failed");
    let failRemoval = true;
    const storage: ThreadOutboxStorage = {
      load: async () => ({ messages: [...stored.values()], errors: [] }),
      write: async (message) => {
        stored.set(message.messageId, message);
      },
      remove: async (message) => {
        if (failRemoval) {
          throw removalCause;
        }
        stored.delete(message.messageId);
      },
    };
    const manager = createThreadOutboxManager<QueuedThreadMessage>({ registry, storage });
    const message = queuedMessage({
      messageId: "message-1",
      createdAt: "2026-06-08T10:00:01.000Z",
    });

    await manager.enqueue(message);
    expect(registry.get(manager.queuedMessagesByThreadKeyAtom)).toEqual({
      "environment-1:thread-1": [message],
    });

    await expect(manager.remove(message)).rejects.toEqual(
      new ThreadOutboxManagerError({
        operation: "remove",
        environmentId: message.environmentId,
        threadId: message.threadId,
        messageId: message.messageId,
        cause: removalCause,
      }),
    );
    expect(registry.get(manager.queuedMessagesByThreadKeyAtom)).toEqual({
      "environment-1:thread-1": [message],
    });

    failRemoval = false;
    await manager.remove(message);
    expect(registry.get(manager.queuedMessagesByThreadKeyAtom)).toEqual({});
    registry.dispose();
  });

  it("rolls an enqueued message back out when the durable write fails", async () => {
    const registry = AtomRegistry.make();
    const writeCause = new Error("disk full");
    const manager = createThreadOutboxManager<QueuedThreadMessage>({
      registry,
      storage: {
        load: async () => ({ messages: [], errors: [] }),
        write: async () => {
          throw writeCause;
        },
        remove: async () => undefined,
      },
    });
    const message = queuedMessage({
      messageId: "message-1",
      createdAt: "2026-06-08T10:00:01.000Z",
    });

    await expect(manager.enqueue(message)).rejects.toEqual(
      new ThreadOutboxManagerError({
        operation: "enqueue",
        environmentId: message.environmentId,
        threadId: message.threadId,
        messageId: message.messageId,
        cause: writeCause,
      }),
    );
    expect(registry.get(manager.queuedMessagesByThreadKeyAtom)).toEqual({});
    registry.dispose();
  });

  it("updates a queued message in place but never resurrects a removed one", async () => {
    const registry = AtomRegistry.make();
    const stored = new Map<MessageId, QueuedThreadMessage>();
    const storage: ThreadOutboxStorage = {
      load: async () => ({ messages: [...stored.values()], errors: [] }),
      write: async (message) => {
        stored.set(message.messageId, message);
      },
      remove: async (message) => {
        stored.delete(message.messageId);
      },
    };
    const manager = createThreadOutboxManager<QueuedThreadMessage>({ registry, storage });
    const message = queuedMessage({
      messageId: "message-1",
      createdAt: "2026-06-08T10:00:01.000Z",
    });

    await manager.enqueue(message);
    const edited = { ...message, text: "edited" };
    await expect(manager.update(edited)).resolves.toBe(true);
    expect(registry.get(manager.queuedMessagesByThreadKeyAtom)).toEqual({
      "environment-1:thread-1": [edited],
    });
    expect(stored.get(message.messageId)).toEqual(edited);

    await manager.remove(edited);
    await expect(manager.update({ ...message, text: "stale flush" })).resolves.toBe(false);
    expect(registry.get(manager.queuedMessagesByThreadKeyAtom)).toEqual({});
    expect(stored.size).toBe(0);
    registry.dispose();
  });

  it("composes concurrent modifications of one message instead of rejecting the later one", async () => {
    const registry = AtomRegistry.make();
    const stored = new Map<MessageId, QueuedThreadMessage>();
    const manager = createThreadOutboxManager<QueuedThreadMessage>({
      registry,
      storage: {
        load: async () => ({ messages: [], errors: [] }),
        write: async (message) => {
          stored.set(message.messageId, message);
        },
        remove: async () => undefined,
      },
    });
    const message = queuedMessage({
      messageId: "message-two-uploads",
      createdAt: "2026-06-08T10:00:01.000Z",
    });
    await manager.enqueue(message);

    // Two attachments finishing together each record their upload on the same message.
    const results = await Promise.all([
      manager.modify(message.messageId, (current) => ({ ...current, text: `${current.text} a` })),
      manager.modify(message.messageId, (current) => ({ ...current, text: `${current.text} b` })),
    ]);

    expect(results).toEqual([true, true]);
    const composed = { ...message, text: `${message.text} a b` };
    expect(registry.get(manager.queuedMessagesByThreadKeyAtom)).toEqual({
      "environment-1:thread-1": [composed],
    });
    expect(stored.get(message.messageId)).toEqual(composed);
    await manager.remove(composed);
    await expect(manager.modify(message.messageId, (current) => current)).resolves.toBe(false);
    registry.dispose();
  });

  it("rejects a stale revision before its payload reaches durable storage", async () => {
    const registry = AtomRegistry.make();
    const writes: string[] = [];
    const manager = createThreadOutboxManager<QueuedThreadMessage>({
      registry,
      storage: {
        load: async () => ({ messages: [], errors: [] }),
        write: async (message) => {
          writes.push(message.text);
        },
        remove: async () => undefined,
      },
    });
    const original = queuedMessage({
      messageId: "message-edit-race",
      createdAt: "2026-06-08T10:00:01.000Z",
    });
    const edited = { ...original, text: "keep my changes" };

    await manager.enqueue(original);
    const revision = manager.revisionOf(original.messageId);
    await manager.update(edited);

    await expect(manager.update({ ...original, text: "stale upload" }, revision)).resolves.toBe(
      false,
    );
    expect(writes).toEqual([original.text, "keep my changes"]);
    expect(registry.get(manager.queuedMessagesByThreadKeyAtom)).toEqual({
      "environment-1:thread-1": [edited],
    });
    registry.dispose();
  });

  it("refuses to remove a message that was rewritten after the removal decision", async () => {
    const registry = AtomRegistry.make();
    const stored = new Map<MessageId, QueuedThreadMessage>();
    const manager = createThreadOutboxManager<QueuedThreadMessage>({
      registry,
      storage: {
        load: async () => ({ messages: [...stored.values()], errors: [] }),
        write: async (message) => {
          stored.set(message.messageId, message);
        },
        remove: async (message) => {
          stored.delete(message.messageId);
        },
      },
    });
    const original = queuedMessage({
      messageId: "message-remove-race",
      createdAt: "2026-06-08T10:00:01.000Z",
    });
    const edited = { ...original, text: "edited while restoring" };

    await manager.enqueue(original);
    const revision = manager.revisionOf(original.messageId);
    await manager.update(edited);

    await expect(manager.remove(original, revision)).resolves.toBe(null);
    expect(registry.get(manager.queuedMessagesByThreadKeyAtom)).toEqual({
      "environment-1:thread-1": [edited],
    });
    expect(stored.get(original.messageId)).toEqual(edited);

    await expect(manager.remove(edited, manager.revisionOf(edited.messageId))).resolves.toEqual(
      edited,
    );
    expect(registry.get(manager.queuedMessagesByThreadKeyAtom)).toEqual({});
    registry.dispose();
  });

  it("retries instead of parking a file message while the server config loads", () => {
    expect(
      resolveThreadOutboxDispatchStep({
        deliveryAction: "send",
        fileAttachments: [{ name: "report.pdf", sizeBytes: 42 }],
        serverConfig: null,
      }),
    ).toEqual({ step: "retry" });
  });

  it("rechecks the route when a large dropped file leaves the queue", () => {
    const decide = (directRoute: boolean) =>
      resolveThreadOutboxDispatchStep({
        deliveryAction: "send",
        fileAttachments: [{ name: "scan.zip", sizeBytes: 67_200_000 }],
        serverConfig: { maxFileUploadBytes: 2 ** 31, directRoute },
      });
    expect(decide(true)).toEqual({ step: "send" });
    const rerouted = decide(false);
    expect(rerouted.step === "restore" && rerouted.reason(mSource)).toBe(
      "'scan.zip' exceeds the 50 MB attachment limit.",
    );
  });

  it("gates a sending file message on the server's file support and limit", () => {
    const unsupported = resolveThreadOutboxDispatchStep({
      deliveryAction: "send",
      fileAttachments: [{ name: "report.pdf", sizeBytes: 42 }],
      serverConfig: { maxFileUploadBytes: undefined },
    });
    expect(unsupported.step === "restore" && unsupported.reason(mSource)).toBe(
      "This server does not support file attachments.",
    );
    const oversized = resolveThreadOutboxDispatchStep({
      deliveryAction: "send",
      fileAttachments: [{ name: "big.zip", sizeBytes: 2 * 1024 * 1024 }],
      serverConfig: { maxFileUploadBytes: 1024 * 1024 },
    });
    expect(oversized.step === "restore" && oversized.reason(mSource)).toBe(
      "'big.zip' exceeds the 1 MB attachment limit.",
    );
    expect(
      resolveThreadOutboxDispatchStep({
        deliveryAction: "send",
        fileAttachments: [{ name: "report.pdf", sizeBytes: 42 }],
        serverConfig: { maxFileUploadBytes: 1024 * 1024 },
      }),
    ).toEqual({ step: "send" });
  });

  it("only removes a missing-thread message after shell synchronization is live", () => {
    expect(
      resolveThreadOutboxDeliveryAction({
        isCreation: false,
        threadExists: false,
        shellStatus: "synchronizing",
        environmentConnected: true,
      }),
    ).toBe("wait");
    expect(
      resolveThreadOutboxDeliveryAction({
        isCreation: false,
        threadExists: false,
        shellStatus: "live",
        environmentConnected: true,
      }),
    ).toBe("remove");
  });

  it("removes a missing-thread message only after a settled family read when idle children can be omitted", () => {
    const missing = {
      isCreation: false,
      threadExists: false,
      shellStatus: "live",
      environmentConnected: true,
    } as const;
    expect(resolveThreadOutboxDeliveryAction({ ...missing, familyRead: "pending" })).toBe("wait");
    expect(resolveThreadOutboxDeliveryAction({ ...missing, familyRead: "failed" })).toBe("wait");
    expect(resolveThreadOutboxDeliveryAction({ ...missing, familyRead: "settled" })).toBe("remove");
  });

  it("sends existing-thread messages whenever connected so queued messages can steer", () => {
    expect(
      resolveThreadOutboxDeliveryAction({
        isCreation: false,
        threadExists: true,
        shellStatus: "live",
        environmentConnected: true,
      }),
    ).toBe("send");
    expect(
      resolveThreadOutboxDeliveryAction({
        isCreation: false,
        threadExists: true,
        shellStatus: "live",
        environmentConnected: false,
      }),
    ).toBe("wait");
  });

  it("sends queued creations once connected and live, removing already-created ones", () => {
    expect(
      resolveThreadOutboxDeliveryAction({
        isCreation: true,
        threadExists: false,
        shellStatus: "cached",
        environmentConnected: false,
      }),
    ).toBe("wait");
    expect(
      resolveThreadOutboxDeliveryAction({
        isCreation: true,
        threadExists: false,
        shellStatus: "synchronizing",
        environmentConnected: true,
      }),
    ).toBe("wait");
    expect(
      resolveThreadOutboxDeliveryAction({
        isCreation: true,
        threadExists: false,
        shellStatus: "live",
        environmentConnected: true,
      }),
    ).toBe("send");
    expect(
      resolveThreadOutboxDeliveryAction({
        isCreation: true,
        threadExists: true,
        shellStatus: "live",
        environmentConnected: true,
      }),
    ).toBe("remove");
  });

  it("round-trips queued PR checkout sources and gates incomplete creations from sending", () => {
    const base = queuedMessage({
      messageId: "message-1",
      createdAt: "2026-06-08T10:00:01.000Z",
    });
    const creationMessage = {
      ...base,
      modelSelection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
      },
      creation: {
        projectId: ProjectId.make("project-1"),
        workspaceMode: "worktree",
        branch: "fork/feature",
        worktreePath: null,
        startFromOrigin: false,
        pullRequestReference: "https://github.com/acme/repo/pull/123",
      },
    } satisfies QueuedThreadMessage;

    expect(decodeQueuedThreadMessage(encodeQueuedThreadMessage(creationMessage))).toEqual(
      creationMessage,
    );
    expect(isQueuedThreadCreationSendable(creationMessage)).toBe(true);
    expect(
      isQueuedThreadCreationSendable({
        ...creationMessage,
        creation: { ...creationMessage.creation, branch: null },
      }),
    ).toBe(false);
    expect(
      isQueuedThreadCreationSendable({
        ...creationMessage,
        creation: { ...creationMessage.creation, branch: "" },
      }),
    ).toBe(false);
    const plainFolderCreation = {
      ...creationMessage,
      creation: {
        ...creationMessage.creation,
        branch: null,
        repositories: ["/workspace/api"],
        startsFromRepositoryDefaults: true,
        captain: true,
        captainForProject: true,
      },
    } satisfies QueuedThreadMessage;
    expect(decodeQueuedThreadMessage(encodeQueuedThreadMessage(plainFolderCreation))).toEqual(
      plainFolderCreation,
    );
    expect(isQueuedThreadCreationSendable(plainFolderCreation)).toBe(true);
    expect(isQueuedThreadCreationSendable({ ...creationMessage, modelSelection: undefined })).toBe(
      false,
    );
    expect(isQueuedThreadCreationSendable(base)).toBe(false);
    expect(isQueuedThreadCreationSendable({ ...creationMessage, text: "  " })).toBe(false);
    expect(
      isQueuedThreadCreationSendable({
        ...creationMessage,
        text: "",
        attachments: [
          {
            id: "image-1",
            type: "image",
            name: "photo.png",
            mimeType: "image/png",
            sizeBytes: 3,
            fileUri: "file:///documents/t3-composer-attachments/photo.png",
            previewUri: "file:///documents/t3-composer-attachments/photo.png",
            uploadedAttachmentId: "pending-photo-png",
            uploadEnvironmentId: EnvironmentId.make("environment-1"),
          },
        ],
      }),
    ).toBe(true);
  });

  it("retries transport failures but drops deterministic command failures", () => {
    expect(shouldRetryThreadOutboxDelivery(new Error("Socket is not connected"))).toBe(true);
    expect(
      shouldRetryThreadOutboxDelivery({
        _tag: "ConnectionTransientError",
        message: "temporarily unavailable",
      }),
    ).toBe(true);
    expect(shouldRetryThreadOutboxDelivery(new Error("Thread no longer exists"))).toBe(false);
    expect(
      shouldRetryThreadOutboxDelivery(
        new OrchestrationDispatchCommandError({ message: "Thread no longer exists" }),
      ),
    ).toBe(false);
    expect(
      shouldRetryThreadOutboxDelivery(
        new EnvironmentAuthorizationError({
          message: "Missing scope",
          requiredScope: "orchestration:operate",
        }),
      ),
    ).toBe(false);
  });

  it("does not resend a settings change the server already rejected", () => {
    // A rejected command ID is answered from its receipt forever, so retrying it never succeeds.
    const rejected = new OrchestrationDispatchCommandError({
      message:
        "Command message-1:runtime-mode was previously rejected: Failed to dispatch orchestration command thread.runtime-mode.set (message-1:runtime-mode).",
    });
    expect(
      resolveThreadOutboxFailureAction({
        stage: "settings-sync",
        error: rejected,
        interrupted: false,
      }),
    ).toBe("restore");
  });

  it("retries every in-flight transport failure by tag, not by message text", () => {
    const socketReasons = [
      new Socket.SocketReadError({ cause: new Error("The network connection was lost.") }),
      new Socket.SocketWriteError({ cause: new Error("Broken pipe") }),
      new Socket.SocketCloseError({ code: 1006 }),
      new Socket.SocketOpenError({ kind: "Timeout", cause: new Error("timeout") }),
    ];
    for (const reason of socketReasons) {
      const error = new RpcClientError.RpcClientError({ reason });
      expect(isTransportConnectionErrorMessage(error.message)).toBe(
        reason._tag === "SocketCloseError" || reason._tag === "SocketOpenError",
      );
      expect(shouldRetryThreadOutboxDelivery(error)).toBe(true);
    }
    expect(
      shouldRetryThreadOutboxDelivery(
        new RpcClientError.RpcClientError({
          reason: new RpcClientError.RpcClientDefect({
            message: "Error decoding message",
            cause: new Error("Unexpected end of JSON input"),
          }),
        }),
      ),
    ).toBe(true);
    expect(
      shouldRetryThreadOutboxDelivery(
        new EnvironmentRpcUnavailableError({
          environmentId: "environment-1",
          message: "Home is not connected.",
        }),
      ),
    ).toBe(true);
    expect(
      shouldRetryThreadOutboxDelivery(
        new EnvironmentNotRegisteredError({ environmentId: EnvironmentId.make("environment-1") }),
      ),
    ).toBe(true);
  });
});

it("keeps the same command across a restart, orders sends and only retries removal after acknowledgment", async () => {
  const a = queuedMessage({ messageId: "one", createdAt: "2026-12-31T12:00:00.000Z" });
  const b = queuedMessage({ messageId: "two", createdAt: "2026-12-31T12:00:01.000Z" });
  const stored = new Map<MessageId, QueuedThreadMessage>();
  const online = Atom.make(false).pipe(Atom.keepAlive);
  const sent: string[] = [];
  const retries: Array<() => void> = [];
  let retry = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  let failedRemoval = false;
  const launch = () => {
    const registry = AtomRegistry.make();
    const manager = createThreadOutboxManager<QueuedThreadMessage>({
      registry,
      storage: {
        load: async () => ({ messages: [...stored.values()].toReversed(), errors: [] }),
        write: async (message) => {
          stored.set(message.messageId, message);
        },
        remove: async (message) => {
          if (!failedRemoval) {
            failedRemoval = true;
            throw new Error("write interrupted");
          }
          stored.delete(message.messageId);
        },
      },
    });
    const delivery = createWaitingMessages({
      manager,
      registry,
      ready: () => online,
      retryAfter: (_, callback) => {
        retries.push(callback);
        retry.resolve();
      },
      send: async (message, markAttempted) => {
        await markAttempted((latest) => ({ ...latest }));
        sent.push(message.commandId);
        return sent.length === 1 ? { kind: "retry" } : { kind: "accepted" };
      },
      withdraw: async () => {
        throw new Error("unexpected withdrawal");
      },
      removed: (message) => {
        if (message.messageId === b.messageId) {
          const stop = registry.subscribe(delivery.dispatching(b.messageId), (active) => {
            if (!active) {
              stop();
              finished.resolve();
            }
          });
        }
      },
      report: (error) => {
        if (!failedRemoval) finished.reject(error);
      },
    });
    return { manager, registry, stop: delivery.start() };
  };
  const first = launch();
  await first.manager.enqueue(a);
  await first.manager.enqueue(b);
  expect(sent).toEqual([]);
  first.registry.set(online, true);
  await retry.promise;
  expect(sent).toEqual([a.commandId]);
  first.stop();
  first.registry.dispose();
  retries.length = 0;
  retry = Promise.withResolvers<void>();
  const next = launch();
  await next.manager.load();
  next.registry.set(online, true);
  await retry.promise;
  expect(sent).toEqual([a.commandId, a.commandId]);
  retries.shift()!();
  await finished.promise;
  expect(sent).toEqual([a.commandId, a.commandId, b.commandId]);
  expect(stored.size).toBe(0);
  next.stop();
  next.registry.dispose();
});

it("does not let reconnect dispatch a message being withdrawn, or edit one the agent started", async () => {
  const registry = AtomRegistry.make();
  const online = Atom.make(false).pipe(Atom.keepAlive);
  const first = queuedMessage({ messageId: "one", createdAt: "2026-12-31T12:00:00.000Z" });
  const manager = createThreadOutboxManager<QueuedThreadMessage>({
    registry,
    storage: {
      load: async () => ({ messages: [first], errors: [] }),
      write: async () => {},
      remove: async () => {},
    },
  });
  const withdrawing = Promise.withResolvers<void>();
  const withdrawn = Promise.withResolvers<void>();
  const sends: string[] = [];
  const recovered: string[] = [];
  const removalAsked = Promise.withResolvers<void>();
  const worker = createWaitingMessages({
    registry,
    manager: {
      ...manager,
      remove: (...args) => {
        const removal = manager.remove(...args);
        removalAsked.resolve();
        return removal;
      },
    },
    ready: () => online,
    send: async (entry) => {
      sends.push(entry.text);
      return { kind: "accepted" };
    },
    withdraw: async () => {
      withdrawing.resolve();
      await withdrawn.promise;
    },
    removed: (entry, restored) => {
      if (restored) recovered.push(entry.text);
    },
    retryAfter: () => {},
    report: () => {},
  });
  const stop = worker.start();
  await manager.load();
  const edit = worker.edit(first);
  await withdrawing.promise;
  registry.set(online, true);
  expect(await worker.edit(first)).toBe(false);
  withdrawn.resolve();
  expect(await edit).toBe(true);
  expect(recovered).toEqual([first.text]);
  expect(sends).toEqual([]);
  await expect(
    withdrawWaitingMessage(
      "sent",
      () => true,
      async () => "started",
    ),
  ).rejects.toThrow(/already/);
  await expect(
    withdrawWaitingMessage(
      "sent",
      () => false,
      async () => "withdrawn",
    ),
  ).rejects.toThrow(/reconnects/);
  stop();
  registry.dispose();
});

it("gives back a refused message that a finished upload changed while it was being sent", async () => {
  const registry = AtomRegistry.make();
  const first = queuedMessage({ messageId: "one", createdAt: "2026-12-31T12:00:00.000Z" });
  const manager = createThreadOutboxManager<QueuedThreadMessage>({
    registry,
    storage: {
      load: async () => ({ messages: [], errors: [] }),
      write: async () => {},
      remove: async () => {},
    },
  });
  const returned = Promise.withResolvers<string>();
  const worker = createWaitingMessages({
    registry,
    manager,
    ready: () => Atom.make(true),
    send: async (entry) => {
      await manager.modify(entry.messageId, (current) => ({ ...current, text: "with its upload" }));
      return { kind: "rejected", reason: "The other file is too large." };
    },
    withdraw: async () => {},
    removed: (entry) => returned.resolve(entry.text),
    retryAfter: () => {},
    report: returned.reject,
  });
  const stop = worker.start();
  await manager.enqueue(first);
  expect(await returned.promise).toBe("with its upload");
  await vi.waitFor(() => expect(registry.get(worker.dispatching(first.messageId))).toBe(false));
  stop();
  registry.dispose();
});

/** A worker whose uploads finish by `finishUpload`; each `write` of one can be held back. */
function uploadingSend(options: {
  readonly send?: Parameters<typeof createWaitingMessages<QueuedThreadMessage>>[0]["send"];
  readonly withdraw?: () => Promise<void>;
  readonly remove?: () => Promise<void>;
}) {
  const registry = AtomRegistry.make();
  const online = Atom.make(true).pipe(Atom.keepAlive);
  const entry = queuedMessage({ messageId: "one", createdAt: "2026-12-31T12:00:00.000Z" });
  const stored = new Map<MessageId, QueuedThreadMessage>();
  let writing = Promise.resolve();
  const manager = createThreadOutboxManager<QueuedThreadMessage>({
    registry,
    storage: {
      load: async () => ({ messages: [entry], errors: [] }),
      write: async (message) => {
        await writing;
        stored.set(message.messageId, message);
      },
      remove: async (message) => {
        await options.remove?.();
        stored.delete(message.messageId);
      },
    },
  });
  const removed: Array<{ text: string; refusal: string | undefined }> = [];
  const retries: Array<() => void> = [];
  const removalAsked = Promise.withResolvers<void>();
  const worker = createWaitingMessages({
    registry,
    manager: {
      ...manager,
      remove: (...args) => {
        const removal = manager.remove(...args);
        removalAsked.resolve();
        return removal;
      },
    },
    ready: () => online,
    send: options.send ?? (async () => ({ kind: "retry" })),
    withdraw: options.withdraw ?? (async () => {}),
    removed: (message, _recovered, refusal) =>
      removed.push({ text: message.text, refusal: refusal?.reason }),
    retryAfter: (_, run) => retries.push(run),
    report: () => {},
  });
  return {
    registry,
    online,
    entry,
    stored,
    manager,
    worker,
    removed,
    retries,
    removalAsked: removalAsked.promise,
    /** The write starts now and ends with the returned call, as on a busy phone. */
    finishUpload: () => {
      const gate = Promise.withResolvers<void>();
      writing = gate.promise;
      const saved = manager.modify(entry.messageId, (current) => ({
        ...current,
        text: `${current.text} uploaded`,
      }));
      return async () => {
        gate.resolve();
        await saved;
      };
    },
  };
}

it("gives a refused message back when its upload is saved during the removal", async () => {
  let endUpload = async () => {};
  const run = uploadingSend({
    send: async () => {
      endUpload = run.finishUpload();
      return { kind: "rejected", reason: "Too large." };
    },
  });
  const stop = run.worker.start();
  await run.manager.load();
  await run.removalAsked;
  await endUpload();
  await vi.waitFor(() =>
    expect(run.registry.get(run.worker.dispatching(run.entry.messageId))).toBe(false),
  );
  expect(run.removed).toEqual([{ text: `${run.entry.text} uploaded`, refusal: "Too large." }]);
  expect(run.stored.size).toBe(0);
  stop();
  run.registry.dispose();
});

it("takes a message back when its upload is saved before or during the removal", async () => {
  for (const moment of ["before", "during"]) {
    let endUpload = async () => {};
    const run = uploadingSend({
      withdraw: async () => {
        if (moment === "during") endUpload = run.finishUpload();
      },
    });
    await run.manager.load();
    if (moment === "before") endUpload = run.finishUpload();
    const edit = run.worker.edit(run.entry);
    if (moment === "during") await run.removalAsked;
    await endUpload();
    expect(await edit).toBe(true);
    expect(run.removed).toEqual([{ text: `${run.entry.text} uploaded`, refusal: undefined }]);
    run.registry.dispose();
  }
});

it("still sends a message whose upload was saved as its delivery began", async () => {
  const sent: string[] = [];
  const run = uploadingSend({
    send: async (message) => {
      sent.push(message.text);
      return { kind: "accepted" };
    },
  });
  run.registry.set(run.online, false);
  const stop = run.worker.start();
  await run.manager.load();
  const endUpload = run.finishUpload();
  run.registry.set(run.online, true);
  await endUpload();
  await vi.waitFor(() => expect(sent).toEqual([`${run.entry.text} uploaded`]));
  await vi.waitFor(() =>
    expect(run.registry.get(run.worker.dispatching(run.entry.messageId))).toBe(false),
  );
  stop();
  run.registry.dispose();
});

it("remembers that a message was taken back to edit when only the retry removes it", async () => {
  let fails = true;
  const run = uploadingSend({
    remove: async () => {
      if (fails) throw new Error("no space");
    },
  });
  run.registry.set(run.online, false);
  const stop = run.worker.start();
  await run.manager.load();
  await expect(run.worker.edit(run.entry)).rejects.toThrow();
  expect(run.removed).toEqual([]);
  fails = false;
  for (const retry of run.retries) retry();
  await vi.waitFor(() =>
    expect(run.removed).toEqual([{ text: run.entry.text, refusal: undefined }]),
  );
  stop();
  run.registry.dispose();
});

it("keeps an upload that was saved while the message was being marked as tried", async () => {
  const run = uploadingSend({
    send: async (message, markAttempted) => {
      await run.finishUpload()();
      await markAttempted((latest) => ({ ...latest, createdAt: "tried" }));
      return { kind: "retry" };
    },
  });
  const stop = run.worker.start();
  await run.manager.load();
  await vi.waitFor(() => expect(run.retries).toHaveLength(1));
  expect(run.stored.get(run.entry.messageId)).toMatchObject({
    text: `${run.entry.text} uploaded`,
    createdAt: "tried",
  });
  stop();
  run.registry.dispose();
});
