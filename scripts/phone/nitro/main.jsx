import "../page/server";
import "../../../apps/mobile-nitro/src/index.tsx";
import { reviewCommentSelectionAtom } from "../../../apps/mobile-nitro/src/features/review/reviewCommentSelection.ts";
import { openTabDetail } from "../../../apps/mobile-nitro/src/navigation/rootNavigation.ts";
import { appAtomRegistry } from "../../../apps/mobile-nitro/src/state/registry.ts";

/** The diff whose lines a comment is on is a native view, so the page picks them itself. */
globalThis.openReviewComment = () => {
  const lines = [
    ["context", "export const beds = ["],
    ["delete", '  { name: "South wall", water: 2 },'],
    ["add", '  { name: "South wall", water: 3 },'],
    ["context", "];"],
  ].map(([change, content], index) => ({
    kind: "line",
    id: `line-${index}`,
    change,
    oldLineNumber: change === "add" ? null : 3 + index,
    newLineNumber: change === "delete" ? null : 3 + index,
    oldPosition: 3 + index,
    newPosition: 3 + index,
    content,
  }));
  appAtomRegistry.set(reviewCommentSelectionAtom, {
    scope: null,
    pending: null,
    target: {
      sectionId: "turn",
      sectionTitle: "Latest turn",
      filePath: "garden/beds.ts",
      lines,
      startIndex: 0,
      endIndex: lines.length - 1,
    },
  });
  openTabDetail("Chats", "ThreadReviewComment", { environmentId: "studio", threadId: "thread-0" });
};
