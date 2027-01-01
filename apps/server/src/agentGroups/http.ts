import type { AgentGroupSummary, AgentGroupMentionRow } from "@t3tools/contracts/agentGroups";
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import { workDoneListedAt } from "@t3tools/contracts/workDoneEntry";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import { annotateEnvironmentRequest, requireEnvironmentScope } from "../auth/http.ts";
import { type AgentGroup, isoTime, mentionRows, withMentionChange } from "./agentGroups.ts";
import * as AgentGroupStore from "./AgentGroupStore.ts";

const PAGE_GROUPS = 30;

/** What the user's apps show of a group. The user sees all of them, private ones included. */
const summary = (group: AgentGroup): AgentGroupSummary => ({
  threadId: group.threadId,
  name: group.name,
  purpose: group.purpose,
  private: group.private,
  createdAt: isoTime(group.createdAt),
  lastPostAt: isoTime(group.lastPostAt),
  ...(group.lastPost === undefined ? {} : { lastPost: group.lastPost }),
  closed: group.closedAt !== undefined,
  ...(group.outcome === undefined ? {} : { outcome: group.outcome }),
  members: group.members.map(({ environmentId, handle, threadId }) => ({
    handle,
    threadId,
    ...(environmentId === undefined ? {} : { environmentId }),
  })),
});

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "agentGroups",
  Effect.fnUntraced(function* (handlers) {
    const store = yield* AgentGroupStore.AgentGroupStore;
    return handlers
      .handle(
        "list",
        Effect.fn("environment.agentGroups.list")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          const key = (group: AgentGroup) => `${group.lastPostAt}:${group.id}`;
          const [beforeAt = Infinity, beforeId = ""] = (() => {
            const [at, id] = args.query.before?.split(":") ?? [];
            return at === undefined ? [] : [Number(at), id];
          })();
          const rest = (yield* store.groups)
            .toSorted(
              (left, right) => right.lastPostAt - left.lastPostAt || (left.id < right.id ? 1 : -1),
            )
            .filter(
              ({ lastPostAt, id }) =>
                lastPostAt < beforeAt || (lastPostAt === beforeAt && id < beforeId),
            );
          const page = rest.slice(0, PAGE_GROUPS);
          // A post reaches the chat a moment before it is counted, and clients ask right then.
          yield* Effect.forEach(page, ({ id }) => store.inTurn(id)(Effect.void), {
            concurrency: "unbounded",
            discard: true,
          });
          const current = new Map((yield* store.groups).map((group) => [group.id, group]));
          return {
            groups: page.map((group) => summary(current.get(group.id) ?? group)),
            ...(rest.length > page.length ? { next: key(page.at(-1)!) } : {}),
          };
        }),
      )
      .handle(
        "get",
        Effect.fn("environment.agentGroups.get")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          const group = (yield* store.groups).find(
            ({ threadId }) => threadId === args.params.threadId,
          );
          return group === undefined ? null : summary(group);
        }),
      )
      .handle(
        "mentions",
        Effect.fn("environment.agentGroups.mentions")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          const { list, before } = args.query;
          const key = (mention: AgentGroupMentionRow) =>
            `${workDoneListedAt(mention, list)} ${mention.threadId}:${mention.postId}`;
          const rows = (yield* store.groups).flatMap(mentionRows);
          const rest = rows
            .filter(({ settledAt }) => (settledAt !== undefined) === (list === "settled"))
            .toSorted((left, right) => (key(left) < key(right) ? 1 : -1))
            .filter((mention) => before === undefined || key(mention) < before);
          const mentions = rest.slice(0, PAGE_GROUPS);
          return {
            mentions,
            settledCount: rows.filter(({ settledAt }) => settledAt !== undefined).length,
            ...(rest.length > mentions.length ? { next: key(mentions.at(-1)!) } : {}),
          };
        }),
      )
      .handle(
        "changeMention",
        Effect.fn("environment.agentGroups.changeMention")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          const at = isoTime(yield* Clock.currentTimeMillis);
          const group = (yield* store.groups).find(
            ({ threadId }) => threadId === args.params.threadId,
          );
          if (group === undefined) return { changed: false, mention: null };
          let changed = false;
          const after = yield* store.change(group.id, (current) => {
            const next = withMentionChange(current, args.payload, at);
            changed = next !== undefined;
            return next ?? current;
          });
          const row = (after === undefined ? [] : mentionRows(after)).find(
            ({ postId }) => postId === args.payload.postId,
          );
          return { changed, mention: row ?? null };
        }),
      );
  }),
);
