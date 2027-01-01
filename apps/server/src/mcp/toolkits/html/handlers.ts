import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { htmlRenderFromToolItem } from "@t3tools/shared/toolOutput";
import * as Effect from "effect/Effect";

import { threadHtmlRenderAttachmentIds } from "../../../attachmentStore.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as ToolFailures from "../../ToolFailures.ts";
import { loadCaller, readThread, unavailable } from "../../threadAccess.ts";
import { HtmlPreviewToolkit, HtmlRenderToolkit, type HtmlToolkit } from "./tools.ts";

type HtmlError = Effect.Error<ReturnType<HtmlRender.HtmlRender["Service"]["preview" | "publish"]>>;

const toFailure = (error: HtmlError) => {
  const { message } = error;
  switch (error._tag) {
    case "HtmlRenderLocalImagesDeniedError":
      return new OrchestratorMcpFailure({ code: "capability_denied", message });
    case "HtmlRenderFileError":
    case "HtmlRenderFileNotFoundError":
    case "HtmlRenderFileTooLargeError":
    case "HtmlRenderImagesNotFoundError":
    case "HtmlRenderImageTooLargeError":
    case "HtmlRenderPageTooLargeError":
    case "HtmlRenderViewportHeightError":
      return new OrchestratorMcpFailure({ code: "invalid_request", message });
    case "HtmlRenderStoreError":
      return new OrchestratorMcpFailure({ code: "orchestration_error", message });
    case "PreviewBrowserInstallingError":
      return ToolFailures.orchestrationFailure("browser_install_pending", message);
    case "PreviewBrowserInstallError":
      return ToolFailures.orchestrationFailure("browser_install_failed", message);
    case "PreviewBrowserUnsupportedError":
      return ToolFailures.orchestrationFailure("browser_unsupported", message);
    case "PreviewBrowserRootError":
      return ToolFailures.orchestrationFailure("browser_root", message);
    case "PreviewBrowserSandboxError":
      return ToolFailures.orchestrationFailure("browser_sandbox", message);
    case "PreviewBrowserLibrariesError":
      return ToolFailures.orchestrationFailure("browser_libraries", message);
    case "HtmlRenderBrowserError":
      return ToolFailures.orchestrationFailure(error.stage, message);
  }
};

// The server reads the file, and each local image the page names, for the caller, so only a thread
// that reads files without asking may pass a path or name a local image; a supervised thread
// passes the HTML and image data its provider already let it read.
const pageSource = Effect.fn("HtmlToolkit.pageSource")(function* (input: {
  readonly html?: string | undefined;
  readonly path?: string | undefined;
}) {
  const { limits } = yield* loadCaller();
  const localImages = limits.runtimeMode === "full-access";
  // Some models fill the unused html with a space and repeat the call when it is refused.
  const html = input.path !== undefined && input.html?.trim() === "" ? undefined : input.html;
  if (html !== undefined && input.path === undefined) {
    return { html, localImages };
  }
  if (input.path === undefined || html !== undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "Pass exactly one of html or path.",
    });
  }
  if (!localImages) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Pass html instead of path: only full-access threads may pass a path.",
    });
  }
  return { path: input.path, localImages };
});

/** Whether `captainId` runs this thread, directly or through threads of its own. */
const runsThread = Effect.fn("HtmlToolkit.runsThread")(function* (
  captainId: ThreadId,
  threadId: ThreadId,
) {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const seen = new Set<ThreadId>();
  let id = threadId;
  while (!seen.has(id)) {
    seen.add(id);
    const shell = yield* threads.getThreadShell(id).pipe(Effect.mapError(unavailable));
    if (shell === null) return false;
    const { parentThreadId, relationshipToParent } = shell.lineage;
    if (relationshipToParent !== "subagent" || parentThreadId === null) return false;
    if (parentThreadId === captainId) return true;
    id = parentThreadId;
  }
  return false;
});

/** Copies a page that a thread `captainId` runs made with `html_render` into the captain's chat. */
export const takeThreadPage = Effect.fn("HtmlToolkit.takeThreadPage")(function* (
  captainId: ThreadId,
  input: { readonly threadId: ThreadId; readonly title?: string | undefined },
) {
  if (!(yield* runsThread(captainId, input.threadId))) {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const isHere =
      (yield* threads.getThreadShell(input.threadId).pipe(Effect.mapError(unavailable))) !== null;
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: isHere
        ? "You can show pages only from threads you run."
        : "No thread on this machine has that id. A page can be shown only from a thread that runs on this machine: have a thread here make it with html_render, from what the other one found.",
    });
  }
  const { projection } = yield* readThread(input.threadId, ["turnItems"], {
    turnItemTypes: ["dynamic_tool"],
    turnItemStatuses: ["completed"],
    shownOutputOnly: true,
  });
  const tools = projection.turnItems.flatMap((item) =>
    item.type === "dynamic_tool" ? [item] : [],
  );
  const own = new Set(threadHtmlRenderAttachmentIds(input.threadId, tools));
  const pages = tools.flatMap((item) => {
    const page = htmlRenderFromToolItem(item);
    return page !== undefined && own.has(page.attachmentId) ? [page] : [];
  });
  const wanted = input.title?.trim();
  const page = wanted ? pages.findLast(({ title }) => title === wanted) : pages.at(-1);
  if (page === undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message:
        pages.length === 0
          ? "That thread has not rendered a page. Ask it to make one with html_render."
          : `That thread has no page with this title. Its pages: ${[...new Set(pages.map(({ title }) => title))].map((title) => JSON.stringify(title)).join(", ")}.`,
    });
  }
  const htmlRender = yield* HtmlRender.HtmlRender;
  return yield* htmlRender.republish(page, captainId).pipe(Effect.mapError(toFailure));
});

const handlers = {
  // Local-file access limits this host browser to T3-launched agents.
  html_preview: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const htmlRender = yield* HtmlRender.HtmlRender;
      const source = yield* pageSource(input);
      const { png, ...preview } = yield* htmlRender
        .preview({
          ...source,
          threadId: scope.thread?.threadId,
          width: input.width,
          appearance: input.appearance,
        })
        .pipe(Effect.mapError(toFailure));
      return {
        ...preview,
        screenshot: {
          mimeType: "image/png" as const,
          data: png,
          width: preview.width,
          height: preview.capturedHeight,
        },
      };
    }),
  ),
  html_render: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "html_render");
      const htmlRender = yield* HtmlRender.HtmlRender;
      const source = yield* pageSource(input);
      const reference = yield* htmlRender
        .publish({ ...source, threadId: thread.threadId, title: input.title, height: input.height })
        .pipe(Effect.mapError(toFailure));
      return {
        htmlRender: reference,
        message:
          "Shown to the reader above your reply. Don't mention or describe the page; reply with only what it doesn't already say.",
      };
    }),
  ),
  show_thread_visual: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "This tool");
      const reference = yield* takeThreadPage(thread.threadId, input);
      return { htmlRender: reference, message: "Shown to the user. Don't describe the page." };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof HtmlToolkit.tools>;

export const layerPreview = McpToolAccess.toLayer(HtmlPreviewToolkit, {
  html_preview: handlers.html_preview,
});

export const layerRender = McpToolAccess.toLayer(HtmlRenderToolkit, {
  html_render: handlers.html_render,
  show_thread_visual: handlers.show_thread_visual,
});
