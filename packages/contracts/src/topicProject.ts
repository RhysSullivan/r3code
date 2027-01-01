import * as HttpServerRespondable from "effect/http/HttpServerRespondable";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Schema from "effect/Schema";

import { ActivityOverview } from "./activityChange.ts";
import { NonNegativeInt, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "./chatAttachment.ts";
import { ModelSelection } from "./modelSelection.ts";
import { ProviderInteractionMode, RuntimeMode } from "./providerPolicy.ts";
import { ResponsibilityOverview } from "./responsibility.ts";
import { TopicProjectSlug } from "./topicProjectSlug.ts";
import { WorkDoneOverview } from "./workDone.ts";

/** What a project made without a name is called until its coordinator learns what it is for. Stored, so never translated. */
export const NEW_TOPIC_PROJECT_NAME = "New Project";
/** The folder a project's coordinator works in when the machine has it: the one with every repository. */
export const PRIMARY_WORKSPACE_FOLDER = "agent-workspace";

/** At or below this the project's knowledge goes to the agent in full; above it the agent searches. */
export const TOPIC_PROJECT_SEARCH_THRESHOLD_TOKENS = 50_000;
export const TOPIC_PROJECT_MAX_KNOWLEDGE_TOKENS = 2_000_000;
export const TOPIC_PROJECT_MAX_DOC_BYTES = 30 * 1024 * 1024;
export const TOPIC_PROJECT_SEARCH_DEFAULT_LIMIT = 5;
export const TOPIC_PROJECT_SEARCH_MAX_LIMIT = 15;

export const estimateTopicProjectTokens = (bytes: number) => Math.ceil(bytes / 4);

export { TopicProjectSlug };

/** `TopicProjectSummary.icon` for an image: what it is, and the start of its sha256. */
const IMAGE_ICON = /^(png|mask):([0-9a-f]{16})$/;

/** An image's shape is drawn in the color of the text around it when it is a `mask`. */
export interface TopicProjectImageIcon {
  readonly type: "png" | "mask";
  readonly revision: string;
}

/** Null for an icon that is a Lucide name, or of a kind a later version adds. */
export function parseTopicProjectImageIcon(icon: string): TopicProjectImageIcon | null {
  const [, type, revision] = IMAGE_ICON.exec(icon) ?? [];
  return revision === undefined ? null : { type: type === "mask" ? "mask" : "png", revision };
}

/** A logo in one color, drawn like the Lucide icons beside it, so sharp at every size. */
export interface TopicProjectShape {
  readonly viewBox: string;
  readonly paths: ReadonlyArray<{ readonly d: string; readonly fillRule: "nonzero" | "evenodd" }>;
}

const SHAPE_PREFIX = "shape:";
/** Lists of projects carry it, so it has to stay small. */
export const TOPIC_PROJECT_SHAPE_MAX_CHARS = 8_192;
const VIEW_BOX = /^-?[\d.]+(?: -?[\d.]+)(?: [\d.]+){2}$/;
const PATH_DATA = /^M[MmLlHhVvCcSsQqTtAaZz\d .,eE+-]+$/;

export const topicProjectShapeIcon = ({ viewBox, paths }: TopicProjectShape) =>
  `${SHAPE_PREFIX}${[viewBox, ...paths.map(({ d, fillRule }) => `${fillRule}:${d}`)].join(";")}`;

/** Null for any other icon. Apps write the parts into an image, so only plain shapes pass. */
export function parseTopicProjectShapeIcon(icon: string): TopicProjectShape | null {
  if (!icon.startsWith(SHAPE_PREFIX) || icon.length > TOPIC_PROJECT_SHAPE_MAX_CHARS) return null;
  const [viewBox = "", ...rest] = icon.slice(SHAPE_PREFIX.length).split(";");
  const paths = rest.flatMap((part) => {
    const [fillRule, d = ""] = part.split(":", 2);
    return (fillRule === "nonzero" || fillRule === "evenodd") && PATH_DATA.test(d)
      ? [{ d, fillRule } as const]
      : [];
  });
  return VIEW_BOX.test(viewBox) && paths.length > 0 && paths.length === rest.length
    ? { viewBox, paths }
    : null;
}

export const topicProjectImageIcon = ({
  type,
  sha256,
}: {
  readonly type: "png" | "mask";
  readonly sha256: string;
}) => `${type}:${sha256.slice(0, 16)}`;

const TopicProjectName = TrimmedNonEmptyString.check(Schema.isMaxLength(200));
const TopicProjectLine = Schema.String.check(Schema.isMaxLength(2_000));
const TopicProjectBadge = Schema.String.check(Schema.isMaxLength(64));
const TopicProjectRepo = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/));
const TopicProjectText = Schema.String.check(Schema.isMaxLength(1_000_000));

export const TopicProjectDocKind = Schema.Literals(["doc", "report", "topic"]);
export type TopicProjectDocKind = typeof TopicProjectDocKind.Type;

export const TopicProjectKbStats = Schema.Struct({
  /** Estimated from the size of knowledge docs and reports. */
  knowledgeTokens: NonNegativeInt,
  searchThreshold: NonNegativeInt,
  maxTokens: NonNegativeInt,
  useSearch: Schema.Boolean,
  fileCount: NonNegativeInt,
  docCount: NonNegativeInt,
  reportCount: NonNegativeInt,
});
export type TopicProjectKbStats = typeof TopicProjectKbStats.Type;

export const TopicProjectDoc = Schema.Struct({
  /** Path inside the project, such as `knowledge/spec.md`. */
  id: Schema.String,
  fileName: Schema.String,
  kind: TopicProjectDocKind,
  sizeBytes: NonNegativeInt,
  estimatedTokens: NonNegativeInt,
  updatedAt: Schema.String,
});
export type TopicProjectDoc = typeof TopicProjectDoc.Type;

export const TopicProjectSummary = Schema.Struct({
  slug: TopicProjectSlug,
  name: Schema.String,
  summary: Schema.String,
  /** The name of a Lucide icon, or an image for `parseTopicProjectImageIcon` or `parseTopicProjectShapeIcon`. */
  icon: Schema.optionalKey(Schema.String),
  color: Schema.optionalKey(Schema.String),
  repos: Schema.Array(Schema.String),
  defaultHost: Schema.optionalKey(Schema.String),
  /** False keeps the project apart from memory outside it. */
  memoryGeneralEnabled: Schema.Boolean,
  coordinatorThreadId: Schema.NullOr(ThreadId),
  /** Threads the user assigned. Only these receive the project's context. */
  threadIds: Schema.Array(ThreadId),
  kbStats: TopicProjectKbStats,
  openAskCount: NonNegativeInt,
  /** Absent on servers that keep none, and when the project's file cannot be read. */
  responsibilities: Schema.optionalKey(ResponsibilityOverview),
  /** Absent likewise, and before the project has finished anything. */
  workDone: Schema.optionalKey(WorkDoneOverview),
  activity: Schema.optionalKey(ActivityOverview),
  reportCount: NonNegativeInt,
  topicCount: NonNegativeInt,
  /** Absent when the project's files do not say, or from an older server. */
  createdAt: Schema.optionalKey(Schema.String),
  updatedAt: Schema.String,
});
export type TopicProjectSummary = typeof TopicProjectSummary.Type;

export const TopicProjectListItem = Schema.Struct({
  ...TopicProjectSummary.fields,
  /** Unassigned threads whose title matches this project. A display grouping only. */
  suggestedThreadIds: Schema.Array(ThreadId),
  /** Assigned threads, then suggested ones. A thread is in at most one project. */
  effectiveThreadIds: Schema.Array(ThreadId),
});
export type TopicProjectListItem = typeof TopicProjectListItem.Type;

const PlaceKey = Schema.String.check(Schema.isPattern(/^0?[a-z]{0,199}[b-z]$/));

/** Where one project stands. Smaller keys sort higher (`@t3tools/shared/pinOrderKey`). */
export const TopicProjectPlace = Schema.Struct({
  key: PlaceKey,
  /** When it was put there, in epoch milliseconds. The newest place for a project wins. */
  at: NonNegativeInt,
});
export type TopicProjectPlace = typeof TopicProjectPlace.Type;

/** Places by slug, also of projects only other machines have. */
export const TopicProjectOrder = Schema.Record(TopicProjectSlug, TopicProjectPlace);
export type TopicProjectOrder = typeof TopicProjectOrder.Type;

/** The newest place of every project, so machines and clients agree whatever order writes arrive in. */
export function mergeTopicProjectOrders(
  orders: ReadonlyArray<TopicProjectOrder | undefined>,
): TopicProjectOrder {
  const merged = new Map<string, TopicProjectPlace>();
  for (const order of orders) {
    for (const [slug, place] of Object.entries(order ?? {})) {
      const known = merged.get(slug);
      if (
        known === undefined ||
        place.at > known.at ||
        (place.at === known.at && place.key > known.key)
      ) {
        merged.set(slug, place);
      }
    }
  }
  return Object.fromEntries(merged);
}

/** Whether one project shows under another. It stays the same project wherever it shows. */
export const TopicProjectLink = Schema.Struct({
  /** Its place among the projects there. Null where it has no link of its own. */
  key: Schema.NullOr(PlaceKey),
  /** Kept out of a project that shows everything, too. */
  hidden: Schema.optionalKey(Schema.Literal(true)),
  /** When the user or an agent decided it, in epoch milliseconds. The newest decision wins. */
  at: NonNegativeInt,
});
export type TopicProjectLink = typeof TopicProjectLink.Type;

/**
 * Which projects show under which, also of projects only other machines have. Read it with
 * `@t3tools/shared/topicProjectGraph`, which leaves out what would make a loop.
 */
export const TopicProjectNesting = Schema.Struct({
  /** By the project that is shown, then by the one it shows under. */
  links: Schema.Record(TopicProjectSlug, Schema.Record(TopicProjectSlug, TopicProjectLink)),
  /** Projects that show every project that is under no other, new ones too. */
  everything: Schema.Record(
    TopicProjectSlug,
    Schema.Struct({ on: Schema.Boolean, at: NonNegativeInt }),
  ),
});
export type TopicProjectNesting = typeof TopicProjectNesting.Type;

export const NO_TOPIC_PROJECT_NESTING: TopicProjectNesting = { links: {}, everything: {} };

const linkRank = ({ key, hidden }: TopicProjectLink) => key ?? (hidden === true ? "" : " ");

/** The newest decision about every link, as `mergeTopicProjectOrders` does for places. */
export function mergeTopicProjectNestings(
  nestings: ReadonlyArray<TopicProjectNesting | undefined>,
): TopicProjectNesting {
  const links: Record<string, Record<string, TopicProjectLink>> = {};
  const everything: Record<string, TopicProjectNesting["everything"][string]> = {};
  for (const nesting of nestings) {
    for (const [slug, parents] of Object.entries(nesting?.links ?? {})) {
      const known = (links[slug] ??= {});
      for (const [parent, link] of Object.entries(parents)) {
        const held = known[parent];
        if (
          held === undefined ||
          link.at > held.at ||
          (link.at === held.at && linkRank(link) > linkRank(held))
        ) {
          known[parent] = link;
        }
      }
    }
    for (const [slug, setting] of Object.entries(nesting?.everything ?? {})) {
      const held = everything[slug];
      if (
        held === undefined ||
        setting.at > held.at ||
        (setting.at === held.at && setting.on && !held.on)
      ) {
        everything[slug] = setting;
      }
    }
  }
  return { links, everything };
}

export const TopicProjectListResult = Schema.Struct({
  projects: Schema.Array(TopicProjectListItem),
  /** The user's own order, empty until they first move a project. Absent on servers that cannot save one. */
  order: Schema.optionalKey(TopicProjectOrder),
  /** Absent on servers that cannot save one. */
  nesting: Schema.optionalKey(TopicProjectNesting),
});
export type TopicProjectListResult = typeof TopicProjectListResult.Type;

export const TopicProjectChange = Schema.Struct({
  slug: TopicProjectSlug,
  /** Counts up, so that two changes in a row are two values. */
  revision: NonNegativeInt,
});
export type TopicProjectChange = typeof TopicProjectChange.Type;

export const TopicProjectDetail = Schema.Struct({
  ...TopicProjectSummary.fields,
  instructions: Schema.String,
  instructionsSha256: Schema.String,
  memory: Schema.String,
  memorySha256: Schema.String,
  docs: Schema.Array(TopicProjectDoc),
  topics: Schema.Array(TopicProjectDoc),
  reports: Schema.Array(TopicProjectDoc),
  keywords: Schema.Array(Schema.String),
  autonomy: Schema.String,
});
export type TopicProjectDetail = typeof TopicProjectDetail.Type;

export const TopicProjectSearchHit = Schema.Struct({
  docId: Schema.String,
  fileName: Schema.String,
  kind: TopicProjectDocKind,
  score: Schema.Number,
  snippet: Schema.String,
});
export type TopicProjectSearchHit = typeof TopicProjectSearchHit.Type;

export const TopicProjectParams = Schema.Struct({ slug: TopicProjectSlug });
export const TopicProjectDocParams = Schema.Struct({
  slug: TopicProjectSlug,
  fileName: Schema.String,
});
export const TopicProjectDocContentParams = Schema.Struct({
  slug: TopicProjectSlug,
  kind: TopicProjectDocKind,
  fileName: Schema.String,
});

export const TopicProjectCreateRequest = Schema.Struct({
  name: TopicProjectName,
  /** Derived from the name when omitted. */
  slug: Schema.optionalKey(TopicProjectSlug),
  summary: Schema.optionalKey(TopicProjectLine),
  icon: Schema.optionalKey(TopicProjectBadge),
  color: Schema.optionalKey(TopicProjectBadge),
  repos: Schema.optionalKey(Schema.Array(TopicProjectRepo)),
  instructions: Schema.optionalKey(TopicProjectText),
  keywords: Schema.optionalKey(Schema.Array(TopicProjectLine)),
});
export type TopicProjectCreateRequest = typeof TopicProjectCreateRequest.Type;

/** Creates a project together with its main chat, a captain that greets the user or acts on `context`. */
export const TopicProjectStartRequest = Schema.Struct({
  ...TopicProjectCreateRequest.fields,
  /** `NEW_TOPIC_PROJECT_NAME` when omitted or blank. */
  name: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
  startCoordinator: Schema.Literal(true),
  /** What the user wants to work on, sent as their first message. The captain greets them without it. */
  context: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_INPUT_CHARS)),
  ),
  /**
   * Names one submission of the new-project form, where the user chose the name. A repeat answers
   * with the project the first one made. Clients from before the form send none.
   */
  requestId: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(100))),
  /** The app `context` was written in. The web app when omitted. */
  creationSource: Schema.optionalKey(Schema.Literals(["web", "mobile"])),
  /** The workspace the chat runs in. The server's primary one when omitted. */
  workspaceProjectId: Schema.optionalKey(ProjectId),
  /** The default for main chats when omitted, or the workspace's where that one is unavailable. */
  modelSelection: Schema.optionalKey(ModelSelection),
  /** Full access when omitted. */
  runtimeMode: Schema.optionalKey(RuntimeMode),
  interactionMode: Schema.optionalKey(ProviderInteractionMode),
});
export type TopicProjectStartRequest = typeof TopicProjectStartRequest.Type;

export const TopicProjectCreatePayload = Schema.Union([
  TopicProjectStartRequest,
  // Refuses a start request that did not decode, which would otherwise lose its chat and `context`.
  Schema.Struct({
    ...TopicProjectCreateRequest.fields,
    startCoordinator: Schema.optionalKey(Schema.Never),
  }),
]);
export type TopicProjectCreatePayload = typeof TopicProjectCreatePayload.Type;

export const TopicProjectUpdateRequest = Schema.Struct({
  name: Schema.optionalKey(TopicProjectName),
  summary: Schema.optionalKey(TopicProjectLine),
  /** Null removes it. */
  icon: Schema.optionalKey(Schema.NullOr(TopicProjectBadge)),
  /** Null removes it. */
  color: Schema.optionalKey(Schema.NullOr(TopicProjectBadge)),
  repos: Schema.optionalKey(Schema.Array(TopicProjectRepo)),
  keywords: Schema.optionalKey(Schema.Array(TopicProjectLine)),
  memoryGeneralEnabled: Schema.optionalKey(Schema.Boolean),
  /** Naming a coordinator also assigns that thread to the project. */
  coordinatorThreadId: Schema.optionalKey(Schema.NullOr(ThreadId)),
});
export type TopicProjectUpdateRequest = typeof TopicProjectUpdateRequest.Type;

export const TopicProjectInstructionsWriteRequest = Schema.Struct({
  content: TopicProjectText,
  /** The version being replaced. Omit to overwrite whatever is there. */
  expectedSha256: Schema.optionalKey(Schema.String),
});
export type TopicProjectInstructionsWriteRequest = typeof TopicProjectInstructionsWriteRequest.Type;

export const TopicProjectMemoryWriteRequest = Schema.Struct({
  /** `MEMORY.md` (the default) or `topics/<name>.md`. */
  path: Schema.optionalKey(Schema.String),
  content: TopicProjectText,
  /** The version being replaced. Omit to overwrite whatever is there. */
  expectedSha256: Schema.optionalKey(Schema.String),
});
export type TopicProjectMemoryWriteRequest = typeof TopicProjectMemoryWriteRequest.Type;

export const TopicProjectWriteResult = Schema.Struct({
  path: Schema.String,
  sha256: Schema.String,
});
export type TopicProjectWriteResult = typeof TopicProjectWriteResult.Type;

export const TopicProjectDocContent = Schema.Struct({
  ...TopicProjectDoc.fields,
  content: Schema.String,
  sha256: Schema.String,
});
export type TopicProjectDocContent = typeof TopicProjectDocContent.Type;

export const TopicProjectDocWriteRequest = Schema.Struct({
  fileName: Schema.String,
  content: Schema.String,
});
export type TopicProjectDocWriteRequest = typeof TopicProjectDocWriteRequest.Type;

export const TopicProjectDocWriteResult = Schema.Struct({
  doc: TopicProjectDoc,
  kbStats: TopicProjectKbStats,
});
export type TopicProjectDocWriteResult = typeof TopicProjectDocWriteResult.Type;

export const TopicProjectDocDeleteResult = Schema.Struct({ kbStats: TopicProjectKbStats });
export type TopicProjectDocDeleteResult = typeof TopicProjectDocDeleteResult.Type;

export const TopicProjectDeleteResult = Schema.Struct({
  slug: TopicProjectSlug,
  /** Folder under the projects directory that now holds the project. */
  trashedTo: Schema.String,
});
export type TopicProjectDeleteResult = typeof TopicProjectDeleteResult.Type;

export const TopicProjectSearchRequest = Schema.Struct({
  query: TrimmedNonEmptyString.check(Schema.isMaxLength(1_000)),
  limit: Schema.optionalKey(
    Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(TOPIC_PROJECT_SEARCH_MAX_LIMIT),
    ),
  ),
});
export type TopicProjectSearchRequest = typeof TopicProjectSearchRequest.Type;

export const TopicProjectThreadRequest = Schema.Struct({
  threadId: ThreadId,
  /** Assigning moves the thread out of any other project. */
  action: Schema.Literals(["assign", "unassign"]),
});
export type TopicProjectThreadRequest = typeof TopicProjectThreadRequest.Type;

/** The user named a responsibility that is gone, such as one the captain just replaced. */
export class TopicProjectResponsibilityNotFoundError extends Schema.TaggedError<TopicProjectResponsibilityNotFoundError>()(
  "TopicProjectResponsibilityNotFoundError",
  { slug: Schema.String, id: Schema.String },
  { httpApiStatus: 404 },
) {
  [HttpServerRespondable.symbol]() {
    return HttpServerResponse.schemaJson(TopicProjectResponsibilityNotFoundError)(this, {
      status: 404,
    });
  }

  override get message(): string {
    return "This item is no longer in the list.";
  }
}

export class TopicProjectNotFoundError extends Schema.TaggedError<TopicProjectNotFoundError>()(
  "TopicProjectNotFoundError",
  { slug: Schema.String, path: Schema.optionalKey(Schema.String) },
  { httpApiStatus: 404 },
) {
  [HttpServerRespondable.symbol]() {
    return HttpServerResponse.schemaJson(TopicProjectNotFoundError)(this, { status: 404 });
  }

  override get message(): string {
    return this.path === undefined
      ? `There is no project named ${this.slug}.`
      : `${this.slug}/${this.path} does not exist.`;
  }
}

export class TopicProjectInvalidError extends Schema.TaggedError<TopicProjectInvalidError>()(
  "TopicProjectInvalidError",
  { reason: Schema.Literals(["file_name", "memory_path", "symlink"]) },
  { httpApiStatus: 400 },
) {
  [HttpServerRespondable.symbol]() {
    return HttpServerResponse.schemaJson(TopicProjectInvalidError)(this, { status: 400 });
  }

  override get message(): string {
    switch (this.reason) {
      case "file_name":
        return "Use a plain file name, without folders or a leading dot.";
      case "memory_path":
        return "Memory is MEMORY.md or topics/<name>.md.";
      case "symlink":
        return "Project files cannot go through a symbolic link.";
    }
  }
}

export class TopicProjectExistsError extends Schema.TaggedError<TopicProjectExistsError>()(
  "TopicProjectExistsError",
  { slug: Schema.String },
  { httpApiStatus: 409 },
) {
  [HttpServerRespondable.symbol]() {
    return HttpServerResponse.schemaJson(TopicProjectExistsError)(this, { status: 409 });
  }

  override get message(): string {
    return `The folder name ${this.slug} is already in use.`;
  }
}

/** The file changed since the caller read it. */
export class TopicProjectConflictError extends Schema.TaggedError<TopicProjectConflictError>()(
  "TopicProjectConflictError",
  {
    path: Schema.String,
    /** Null when the file does not exist. */
    currentSha256: Schema.NullOr(Schema.String),
  },
  { httpApiStatus: 409 },
) {
  [HttpServerRespondable.symbol]() {
    return HttpServerResponse.schemaJson(TopicProjectConflictError)(this, { status: 409 });
  }

  override get message(): string {
    return `${this.path} changed since it was read. Reload it, merge, then save again.`;
  }
}

export class TopicProjectTooLargeError extends Schema.TaggedError<TopicProjectTooLargeError>()(
  "TopicProjectTooLargeError",
  { limit: Schema.Literals(["doc_bytes", "project_tokens"]) },
  { httpApiStatus: 413 },
) {
  [HttpServerRespondable.symbol]() {
    return HttpServerResponse.schemaJson(TopicProjectTooLargeError)(this, { status: 413 });
  }

  override get message(): string {
    return this.limit === "doc_bytes"
      ? "A document can be at most 30 MB."
      : "This project has no room left for that document.";
  }
}
