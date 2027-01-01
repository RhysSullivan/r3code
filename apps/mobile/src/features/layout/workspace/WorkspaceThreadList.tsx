import { useAtomValue } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react-native";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { resolveOlderSettledScopes } from "@t3tools/client-runtime/state/thread-list";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import { useGT, useMessages } from "gt-react-native";
import { useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { NewThreadButton } from "../../../components/NewThreadButton";
import { ProjectFavicon } from "../../../components/ProjectFavicon";
import { RelativeTime } from "../../../components/RelativeTime";
import { AppActivityIndicator } from "../../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../../components/ui/AppText";
import { EmptyState } from "../../../components/ui/EmptyState";
import { ScreenContent } from "../../../components/ui/ScreenContent";
import { scopedThreadKey } from "../../../lib/scopedEntities";
import { NativeScrollView } from "../../../native/NativeScrollViewMarker";
import { useProject, useProjects } from "../../../state/entities";
import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "../../../state/olderSettledShelf";
import { threadListEnvironmentsAtom } from "../../../state/presentation";
import { steadyNavigationThreadShellsAtom, useThreadListOnScreen } from "../../../state/threads";
import { useLaunchingThreads } from "../../../state/use-pending-new-tasks";
import { useSavedEnvironmentLabels } from "../../../state/use-remote-environment-registry";
import { useWorkspaceState } from "../../../state/workspace";
import { deriveHomeEmptyState } from "../../home/home-empty-state";
import { ThreadRowStatus, threadRowStatusLabel } from "../../threads/thread-list-items";
import { useThreadsBesideProjects } from "../../topicProjects/useTopicProjects";
import {
  resolveThreadListRowStatus,
  threadHasUnseenCompletion,
  THREAD_LIST_SETTLED_PAGE_COUNT,
} from "@t3tools/client-runtime/state/thread-list";
import { useSelectWorkspaceDetail } from "./useSelectWorkspaceDetail";

function ThreadRow({ thread, timestamp }: { thread: EnvironmentThreadShell; timestamp: string }) {
  const gt = useGT();
  const selectDetail = useSelectWorkspaceDetail();
  const { environmentId, projectId, id: threadId } = thread;
  const project = useProject({ environmentId, projectId });
  const environment = useSavedEnvironmentLabels().get(environmentId);
  const status = resolveThreadListRowStatus(thread);
  const label = threadRowStatusLabel(status, {
    goalActive: thread.goal?.status === "active",
    unread: status === "ready" && threadHasUnseenCompletion(thread),
  });
  return (
    <Pressable
      accessibilityRole="button"
      className="flex-row items-center gap-3 rounded-xl px-3 active:bg-row-hover"
      onPress={() => selectDetail({ name: "Thread", params: { environmentId, threadId } })}
    >
      {project ? (
        <ProjectFavicon
          environmentId={environmentId}
          faviconPath={project.faviconPath}
          projectIcon={project.projectIcon}
          projectTitle={project.title}
          workspaceRoot={project.workspaceRoot}
          size={28}
        />
      ) : null}
      <View className="min-w-0 flex-1 gap-1 border-b border-separator py-3.5">
        <View className="flex-row items-center gap-2">
          <Text className="min-w-0 flex-1 text-base font-t3-bold text-foreground" numberOfLines={1}>
            {thread.title || gt`Untitled thread`}
          </Text>
          <Text className="text-xs tabular-nums text-foreground-tertiary">
            <RelativeTime timestamp={timestamp} />
          </Text>
        </View>
        <View className="flex-row items-center gap-2">
          <Text className="min-w-0 flex-1 text-sm text-foreground-muted" numberOfLines={1}>
            {[project?.title, environment, thread.branch].filter(Boolean).join(" · ")}
          </Text>
          {label ? (
            <ThreadRowStatus
              environmentId={environmentId}
              selected={false}
              value={{ kind: "run", label, timerStartedAt: null }}
            />
          ) : null}
        </View>
      </View>
    </Pressable>
  );
}

function EmptyThreadList() {
  const { state } = useWorkspaceState();
  const empty = deriveHomeEmptyState(state, useProjects().length, useMessages());
  return <EmptyState variant="plain" title={empty.title} detail={empty.detail} />;
}

/** The unfiltered detail pane is independent of the sidebar's search, folders and collapsed shelves. */
export function WorkspaceThreadList(props: { readonly onStartNewTask?: () => void }) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  useThreadListOnScreen(true);
  const threads = useLaunchingThreads(useAtomValue(steadyNavigationThreadShellsAtom));
  const threadsBesideProjects = useThreadsBesideProjects(threads);
  const rows = useMemo(
    () =>
      threadsBesideProjects
        .map((thread) => {
          const timestamp = resolveThreadActivityTimestamp(thread) ?? thread.updatedAt;
          return { thread, timestamp, time: Date.parse(timestamp) };
        })
        .sort((a, b) => b.time - a.time),
    [threadsBesideProjects],
  );
  const { settlementEnvironmentIds } = useAtomValue(threadListEnvironmentsAtom);
  const scopes = useMemo(
    () => resolveOlderSettledScopes({ environmentIds: [...settlementEnvironmentIds] }),
    [settlementEnvironmentIds],
  );
  // Grow the shared history by one page as the reader approaches the end of this flat list.
  const [visibleCount, setVisibleCount] = useState(THREAD_LIST_SETTLED_PAGE_COUNT);
  const shelf = useOlderSettledShelf({ scopes, expanded: true, visibleCount });
  useOlderSettledShelfGrowth(shelf, threads);
  return (
    <ScreenContent surface="screen">
      <View className="w-full max-w-[840px] flex-1 self-center">
        <LegendList
          className="flex-1"
          renderScrollComponent={NativeScrollView}
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={{ paddingHorizontal: 12, paddingTop: 8, paddingBottom: 20 }}
          data={rows}
          keyExtractor={({ thread }) => scopedThreadKey(thread.environmentId, thread.id)}
          estimatedItemSize={74}
          renderItem={({ item }) => <ThreadRow thread={item.thread} timestamp={item.timestamp} />}
          onEndReached={() => setVisibleCount(threads.length + THREAD_LIST_SETTLED_PAGE_COUNT)}
          onEndReachedThreshold={0.5}
          ListEmptyComponent={shelf.loading || shelf.failed ? null : <EmptyThreadList />}
          ListFooterComponent={
            shelf.failed ? (
              <Pressable
                accessibilityRole="button"
                className="items-center p-4"
                onPress={shelf.retry}
              >
                <Text className="text-base text-foreground">{gt`Could not load older threads. Retry`}</Text>
              </Pressable>
            ) : shelf.loading ? (
              <AppActivityIndicator className="my-4" />
            ) : null
          }
        />
        {props.onStartNewTask ? (
          <NewThreadButton
            extended
            className="self-center"
            style={{ marginBottom: insets.bottom + 12 }}
            onPress={props.onStartNewTask}
          />
        ) : null}
      </View>
    </ScreenContent>
  );
}
