/**
 * Answers the app's requests and its socket inside the page, in the wire format of the real server.
 * Every answer goes through the contracts' own schemas, so data that the app would refuse fails here.
 */
import {
  AgentGroupListResult,
  AgentGroupMentionPage,
  AgentGroupSummary,
} from "@t3tools/contracts/agentGroups";
import { AuthSessionState } from "@t3tools/contracts/auth";
import { ChatNotificationPage } from "@t3tools/contracts/chatNotification";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import {
  OrchestrationV2ShellHttpSnapshot,
  OrchestrationV2ThreadBoundedSnapshot,
} from "@t3tools/contracts/orchestrationV2";
import { WsRpcGroup } from "@t3tools/contracts/rpc";
import { ResponsibilityListResult } from "@t3tools/contracts/responsibility";
import {
  TopicProjectDetail,
  TopicProjectDocContent,
  TopicProjectListResult,
} from "@t3tools/contracts/topicProject";
import { WorkDonePage } from "@t3tools/contracts/workDoneEntry";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as RpcSchema from "effect/rpc/RpcSchema";
import { madeAsset } from "./chats";
import * as W from "./world";
const missing = new Set();
Object.assign(globalThis, { phoneMissing: missing });
const encode = (schema, value) => {
  const toJson = Schema.toCodecJson(schema);
  return Schema.encodeUnknownSync(toJson)(value);
};
/** For what only changes something: there is nothing to say back. */
const DONE = () => new Response(null, { status: 204 });
const http = [
  [
    /^\/api\/orchestration\/shell$/,
    () => encode(OrchestrationV2ShellHttpSnapshot, { ...W.shellSnapshot, eventLogId: W.EVENT_LOG }),
  ],
  [
    /^\/api\/orchestration\/threads\/([^/]+)\/bounded$/,
    ([, id]) =>
      encode(OrchestrationV2ThreadBoundedSnapshot, {
        projection: W.projection(ThreadId.make(decodeURIComponent(id))),
        snapshotSequence: 1,
        eventLogId: W.EVENT_LOG,
        historyCursor: null,
        hasMoreHistory: false,
        latestLocalTurnOrdinal: null,
      }),
  ],
  [/^\/\.well-known\/t3\/environment$/, () => encode(ExecutionEnvironmentDescriptor, W.descriptor)],
  [
    /^\/api\/auth\/websocket-ticket/,
    () => ({
      ticket: "made-up",
      expiresAt: new Date(Date.now() + 36e5).toISOString(),
    }),
  ],
  [/^\/api\/topic-projects$/, () => encode(TopicProjectListResult, W.topicProjects)],
  [
    /^\/api\/topic-projects\/([^/]+)\/work-done$/,
    (m, u) => encode(WorkDonePage, W.workDone(m[1], u.searchParams.get("list"))),
  ],
  // Settling and snoozing. The app shows these by itself until it reads the lists again.
  [/^\/api\/topic-projects\/([^/]+)\/activity$/, DONE],
  [
    /^\/api\/topic-projects\/([^/]+)\/responsibilities$/,
    ([, slug]) =>
      encode(ResponsibilityListResult, {
        responsibilities: slug === "p0" ? W.responsibilities : [],
      }),
  ],
  [
    /^\/api\/topic-projects\/([^/]+)\/docs\/([^/]+)\/([^/]+)$/,
    ([, slug, kind, fileName]) =>
      encode(TopicProjectDocContent, W.projectDoc(slug, kind, decodeURIComponent(fileName))),
  ],
  [
    /^\/api\/topic-projects\/(p\d+)$/,
    ([, slug]) => encode(TopicProjectDetail, W.projectDetail(slug)),
  ],
  [/^\/api\/agent-groups$/, () => encode(AgentGroupListResult, W.agentGroups)],
  [
    /^\/api\/agent-groups\/([^/]+)$/,
    (m) => {
      const id = decodeURIComponent(m[1]);
      return encode(
        AgentGroupSummary,
        W.agentGroups.groups.find((g) => g.threadId === id),
      );
    },
  ],
  [/^\/api\/agent-group-mentions$/, () => encode(AgentGroupMentionPage, W.mentions)],
  [/^\/api\/notifications$/, () => encode(ChatNotificationPage, W.notifications)],
  [/^\/api\/auth\/session$/, () => encode(AuthSessionState, W.session)],
];
const real = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (input, init) => {
  const url = new URL(input.url ?? String(input), location.href);
  if (url.origin !== W.HTTP)
    return url.origin === location.origin || url.protocol === "data:" || url.protocol === "blob:"
      ? real(input, init)
      : Promise.reject(new TypeError("offline"));
  // The browser makes these up as it does for an <img>, see browser.mjs.
  if (url.pathname.startsWith("/api/assets/")) return real(input, init);
  const method = init?.method ?? input.method ?? "GET";
  const kept = /^\/api\/topic-projects\/(order|nesting)$/.exec(url.pathname)?.[1];
  if (kept) {
    const change = await new Response(init?.body ?? input.body).json();
    const { links, everything } = W.topicProjects.nesting;
    W.topicProjects[kept] =
      kept === "order"
        ? { ...W.topicProjects.order, ...change }
        : {
            links: Object.fromEntries(
              [...new Set([...Object.keys(links), ...Object.keys(change.links)])].map((slug) => [
                slug,
                { ...links[slug], ...change.links[slug] },
              ]),
            ),
            everything: { ...everything, ...change.everything },
          };
    return Response.json(W.topicProjects[kept]);
  }
  if (method === "POST" && url.pathname === "/api/topic-projects") {
    const made = W.createProject(await new Response(init?.body ?? input.body).json());
    return Response.json(encode(TopicProjectDetail, made));
  }
  const changed = /^\/api\/topic-projects\/(p\d+)$/.exec(url.pathname)?.[1];
  if (method === "PATCH" && changed) {
    const change = await new Response(init?.body ?? input.body).json();
    return Response.json(encode(TopicProjectDetail, W.updateProject(changed, change)));
  }
  for (const [path, answer] of http) {
    const m = url.pathname.match(path);
    if (!m) continue;
    if (answer === DONE) return DONE();
    const isAsked = method === "GET" || path.source.includes("ticket");
    return Response.json(isAsked ? answer(m, url) : {});
  }
  missing.add(`${method} ${url.pathname}`);
  return Response.json({ error: "not made up here" }, { status: 501 });
};
const rpcs = WsRpcGroup.requests;
/** `stream` keeps its request open after what it sends; `once` ends it. */
const stream = {
  subscribeServerConfig: () => [
    {
      version: 1,
      type: "snapshot",
      config: W.config(),
    },
  ],
  "scheduledTasks.subscribe": () => [W.schedules],
  "orchestration.subscribeShell": () => [
    {
      kind: "snapshot",
      snapshot: W.shellSnapshot,
    },
    {
      kind: "synchronized",
      eventLogId: W.EVENT_LOG,
    },
  ],
  "orchestration.subscribeThread": (p) => {
    const projection = W.projection(ThreadId.make(p.threadId));
    return projection
      ? [
          {
            kind: "snapshot",
            snapshotSequence: 1,
            projection,
            historyCursor: null,
            hasMoreHistory: false,
          },
          {
            kind: "synchronized",
            eventLogId: W.EVENT_LOG,
          },
        ]
      : [];
  },
  "orchestration.subscribeCommandOutput": ({ threadId, itemId }) => {
    const row = W.projection(ThreadId.make(threadId))?.visibleTurnItems.find(
      ({ item }) => item.id === itemId,
    );
    return row?.item.output === undefined
      ? []
      : [
          {
            kind: "replace",
            text: row.item.output,
            truncated: false,
            running: row.item.status === "running",
          },
        ];
  },
};
const once = {
  // Long output stays out of the thread, and an open row asks for it.
  "orchestration.getTurnItem": ({ threadId, itemId }) => {
    const { outputOmitted: _, ...item } = W.projection(
      ThreadId.make(threadId),
    ).visibleTurnItems.find((row) => row.item.id === itemId).item;
    return { item };
  },
  "vcs.listRefs": () => ({
    refs: [],
    isRepo: false,
    hasPrimaryRemote: false,
    nextCursor: null,
    totalCount: 0,
  }),
  // Past the snapshot, so a sent message waits for its run as it does on a phone.
  "orchestration.dispatchCommand": () => ({ sequence: 2 }),
  "assets.createUrl": ({ resource }) => madeAsset(resource),
  "server.probe": () => ({ serverTime: new Date().toISOString() }),
};
const codecs = new Map();
const codec = (tag) => {
  let c = codecs.get(tag);
  if (!c) {
    const rpc = rpcs.get(tag);
    const s = Option.getOrUndefined(RpcSchema.getStreamSchemas(rpc.successSchema));
    codecs.set(tag, (c = s ? s.success : rpc.successSchema));
  }
  return c;
};
class PageSocket extends EventTarget {
  url;
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  readyState = 0;
  binaryType = "blob";
  bufferedAmount = 0;
  protocol = "";
  extensions = "";
  onopen;
  onmessage;
  onclose;
  onerror;
  constructor(url) {
    super();
    this.url = url;
    setTimeout(() => {
      this.readyState = 1;
      this.#emit(new Event("open"));
    });
  }
  #emit(e) {
    this["on" + e.type]?.(e);
    this.dispatchEvent(e);
  }
  #say(m) {
    queueMicrotask(
      () =>
        this.readyState === 1 &&
        this.#emit(new MessageEvent("message", { data: JSON.stringify(m) })),
    );
  }
  send(data) {
    const text = typeof data === "string" ? data : new TextDecoder().decode(data);
    for (const m of [JSON.parse(text)].flat()) {
      if (m._tag === "Ping") this.#say({ _tag: "Pong" });
      if (m._tag !== "Request") continue;
      const requestId = m.id;
      try {
        if (stream[m.tag])
          for (const v of stream[m.tag](m.payload))
            this.#say({
              _tag: "Chunk",
              requestId,
              values: [encode(codec(m.tag), v)],
            });
        else if (once[m.tag])
          this.#say({
            _tag: "Exit",
            requestId,
            exit: {
              _tag: "Success",
              value: encode(codec(m.tag), once[m.tag](m.payload)),
            },
          });
        else missing.add(m.tag);
      } catch (e) {
        console.error(
          "[phone] the made-up answer to",
          m.tag,
          "does not fit its schema:",
          String(e?.message ?? e).slice(0, 1500),
        );
      }
    }
  }
  close(code = 1e3) {
    if (this.readyState > 1) return;
    this.readyState = 3;
    this.#emit(
      new CloseEvent("close", {
        code,
        wasClean: true,
      }),
    );
  }
}
const Real = globalThis.WebSocket;
globalThis.WebSocket = new Proxy(Real, {
  construct: (_t, [url, p]) =>
    String(url).startsWith(W.HTTP.replace("http", "ws"))
      ? new PageSocket(String(url))
      : new Real(url, p),
});
