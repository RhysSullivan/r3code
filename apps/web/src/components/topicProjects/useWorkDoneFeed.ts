import { useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  createWorkDoneFeedAtoms,
  moreWorkDone,
  type WorkDoneFeedSource,
} from "@t3tools/client-runtime/work-done";

import { groupMentionPageAtom } from "../../lib/agentGroups";
import { chatNotificationPageAtom } from "../../lib/chatNotifications";
import { topicProjectWorkDoneAtom } from "../../lib/topicProjects";
import { environmentQueryDataAtom } from "../../state/query";

const feedAtoms = createWorkDoneFeedAtoms(({ environmentId, slug, chats, list, before }) =>
  slug === undefined
    ? (chats === true ? chatNotificationPageAtom : groupMentionPageAtom)({
        environmentId,
        list: list ?? "active",
        before,
      })
    : environmentQueryDataAtom(
        topicProjectWorkDoneAtom({
          environmentId,
          input: {
            slug,
            ...(list === undefined ? {} : { list }),
            ...(before === undefined ? {} : { before }),
          },
        }),
      ),
);

/** What several projects finished and what other chats have for the user, newest first, read further back as `showMore` is called. */
export function useWorkDoneFeed(sources: ReadonlyArray<WorkDoneFeedSource>) {
  const { limitAtom, feedAtom, wholeFeedAtom } = feedAtoms(sources);
  const feed = useAtomValue(feedAtom);
  const setLimit = useAtomSet(limitAtom);
  return { ...feed, wholeFeedAtom, showMore: () => setLimit(moreWorkDone) };
}
