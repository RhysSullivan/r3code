import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-i18n";

import { useMessages } from "../../i18n/messages.ts";
import { HomePageList, type HomePageProps } from "../home/HomePageList.tsx";
import { HomePageAction, HomePageTitle } from "../home/HomePageTitle.tsx";
import { useProjectRows } from "./useProjectRows.tsx";

const NO_ROWS = [] as const;

/** Every project across folders and machines, each with the ones under it. */
export function ProjectsPage(
  props: HomePageProps & {
    /** The list row of the open thread, or null beside none. */
    readonly selectedThreadKey: string | null;
    readonly onOpenThread: (thread: ScopedThreadRef) => void;
  },
) {
  const m = useMessages();
  const { selectedThreadKey, onOpenThread, ...page } = props;
  const { rows, renderRow, newProject } = useProjectRows({
    pane: page.pane,
    isVisible: page.isVisible,
    selectedThreadKey,
    onOpenThread,
    bottomInset: page.insets.bottom,
  });
  return (
    <HomePageList
      {...page}
      page="projects"
      rows={rows ?? NO_ROWS}
      renderRow={renderRow}
      estimatedRowSize={60}
      header={
        <HomePageTitle
          pane={page.pane}
          action={
            newProject === null ? null : (
              <HomePageAction pane={page.pane} label={m(msg("New project"))} onPress={newProject} />
            )
          }
        >
          {m(msg({ context: "thread list section, topics that group threads" })`Projects`)}
        </HomePageTitle>
      }
      empty={null}
    />
  );
}
