import { useAtom } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react-native";
import { useNavigation } from "@react-navigation/native";
import {
  responsibilityHandlerName,
  type ResponsibilityLine,
  responsibilityLine,
  responsibilityNeighbors,
  type ResponsibilityPanelItem,
  responsibilityPanel,
  responsibilityPanelTitle,
  responsibilityRequest,
  responsibilitySectionText,
  responsibilityTarget,
  responsibilityThreadTitle,
} from "@t3tools/client-runtime/responsibilities";
import { type CaptainThreadGroup } from "@t3tools/client-runtime/state/captain";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { formatLiveDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { isClosedResponsibility } from "@t3tools/contracts/responsibility";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { type ReactNode, useRef, useState } from "react";
import { Pressable, type TextInputInstance, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RelativeTime } from "../../components/RelativeTime";
import { AppBar } from "../../components/ui/AppBar";
import type { AppBarMenu } from "../../components/ui/AppBar.types";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { Menu } from "../../components/ui/Menu";
import type { MenuProps } from "../../components/ui/Menu.types";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SearchField } from "../../components/ui/SearchField";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { SheetPane } from "../../components/ui/SheetPane";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { cn } from "../../lib/cn";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { appAtomRegistry } from "../../state/atom-registry";
import { threadEnvironment, threadFamilies } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { SubagentStatusDot } from "../threads/SubagentStatusDot";
import type { SubagentRowTone } from "../threads/threadAgentsPresentation";
import { useVisibleElapsedClock } from "../threads/use-visible-second-clock";
import { OfflineNote } from "./OfflineNote";
import { useMessageTimeFormatter } from "../threads/useMessageTimeFormatter";
import { type LoadedResponsibilities, ResponsibilitySources } from "./ResponsibilitySources";
import { ResponsibilityStatusSymbol } from "./ResponsibilityStatusSymbol";
import { changeProjectResponsibility } from "./topicProjectActions";
import { projectListItemsAtom, projectListOffsets } from "./projectList";
import type { TopicProject } from "./topicProjects";
import { useOpenResponsibility } from "./useOpenResponsibility";
import { useResponsibilityScope } from "./useTopicProjects";

type EntryItem = Extract<ResponsibilityPanelItem, { readonly type: "entry" }>;
type ThreadItem = Extract<ResponsibilityPanelItem, { readonly type: "thread" }>;

interface SheetProps {
  /** The chat it belongs to. */
  readonly hostRef: ScopedThreadRef;
  /** The project of that chat. The list covers those under it too, and rows then name theirs. */
  readonly project: TopicProject;
  readonly isInspector: boolean;
}

/**
 * What a project takes care of and what each thing waits for, from its main chat. A tap goes
 * straight to where the user can act on it or look at it. Threads show on their own only while
 * nothing in the list accounts for them, or before the list has anything.
 */
export function ResponsibilitiesSheet(props: SheetProps) {
  return (
    <ResponsibilitySources scope={useResponsibilityScope(props.project, props.hostRef)}>
      {(sources) => <ResponsibilityList {...props} sources={sources} />}
    </ResponsibilitySources>
  );
}

function ResponsibilityList(
  props: SheetProps & { readonly sources: ReadonlyArray<LoadedResponsibilities> },
) {
  const { hostRef, sources, isInspector } = props;
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const searchRef = useRef<TextInputInstance | null>(null);
  const [query, setQuery] = useState("");
  const { items, inProgress } = responsibilityPanel({ sources, query });
  const { missing, open, openPlace, openThread } = useOpenResponsibility(hostRef, isInspector);
  const sourceOf = (item: EntryItem | ThreadItem) =>
    sources.find(({ project }) => project.key === item.project.key);
  const hostKey = threadKey(hostRef);
  const [marks, setMarks] = useAtom(projectListItemsAtom);
  const marked = marks.get(hostKey);
  const mark = ({ key }: EntryItem | ThreadItem) => setMarks(new Map(marks).set(hostKey, key));
  const offsetKey = `${hostRef.environmentId}:${hostRef.threadId}`;
  const [openedAt] = useState(() => projectListOffsets.get(offsetKey) ?? 0);
  const reads = sources.map(({ familyRead }) => familyRead);
  const title = responsibilityPanelTitle({ inProgress }, m);
  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn, "project stop");
  const host = sources.find(
    ({ project: { chatRef } }) =>
      chatRef.environmentId === hostRef.environmentId && chatRef.threadId === hostRef.threadId,
  );
  const working = host?.rows.filter(({ active }) => active).length ?? 0;
  const stopAll = () =>
    Dialog.confirm({
      title: gt`Stop everything in this project?`,
      message: gt`${plural(
        { count: working },
        {
          "=0": "This stops the captain. Write to it to go on.",
          one: part`This stops the captain and the ${{ count: working }} thread that is working. Write to the captain to go on.`,
          other: part`This stops the captain and the ${{ count: working }} threads that are working. Write to the captain to go on.`,
        },
      )}`,
      confirmText: gt`Stop everything`,
      destructive: true,
      onConfirm: () =>
        void interruptTurn({
          environmentId: hostRef.environmentId,
          input: { threadId: hostRef.threadId },
        }),
    });
  const menus: AppBarMenu[] =
    host?.canEdit === true && host.isBusy
      ? [
          {
            title: gt`More actions`,
            icon: "ellipsis",
            items: [
              {
                id: "stop",
                title: gt`Stop everything…`,
                icon: "stop.fill",
                destructive: true,
                onPress: stopAll,
              },
            ],
          },
        ]
      : [];

  /** The threads and the message behind an entry, then what can be done to it by hand. */
  const actionsFor = (item: EntryItem, source: LoadedResponsibilities) => {
    const { entry, handlers } = item.view;
    const { id } = entry;
    const { slug, chatRef } = item.project;
    const change = (next: Parameters<typeof changeProjectResponsibility>[2]) =>
      void changeProjectResponsibility(chatRef.environmentId, slug, next);
    const actions: {
      readonly id: string;
      readonly title: string;
      readonly run: () => void;
      readonly attributes?: { readonly disabled?: boolean; readonly destructive?: boolean };
    }[] = handlers.flatMap((handler) => {
      const { threadRef } = handler;
      if (threadRef === null) return [];
      const name = responsibilityHandlerName(handler, m);
      return [
        {
          id: `thread:${handler.key}`,
          title: gt`Open ${{ name }}`,
          run: () => openThread(source.targetOf(threadRef), name),
        },
      ];
    });
    const request = responsibilityRequest(entry, item.project);
    if (request !== null && source.reach.canOpen(request.threadRef, "message")) {
      actions.push({
        id: "request",
        title: gt`Go to what you wrote`,
        run: () => openPlace(request, source, false, entry),
      });
    }
    if (!source.canEdit) return actions;
    const closed = isClosedResponsibility(entry);
    actions.push(
      closed
        ? {
            id: "reopen",
            title: gt({ context: "verb, make a finished item open again" })`Reopen`,
            run: () => change({ type: "reopen", id }),
          }
        : {
            id: "done",
            title: gt`Mark done`,
            run: () => change({ type: "close", id, status: "done" }),
          },
      {
        id: "rename",
        title: gt({ context: "verb, change a title" })`Rename`,
        run: () =>
          void Dialog.prompt({
            title: gt({ context: "verb, change a title" })`Rename`,
            initialValue: entry.title,
            confirmText: gt`Save`,
            onConfirm: (value) => {
              const next = value.trim();
              if (next !== "" && next !== entry.title) change({ type: "rename", id, title: next });
            },
          }),
      },
    );
    if (closed) return actions;
    const { up, down } = responsibilityNeighbors(items, item.key);
    actions.push(
      {
        id: "up",
        title: gt`Move up`,
        attributes: { disabled: up === null },
        run: () => {
          if (up !== null) change({ type: "move", id, targetId: up, placement: "before" });
        },
      },
      {
        id: "down",
        title: gt`Move down`,
        attributes: { disabled: down === null },
        run: () => {
          if (down !== null) change({ type: "move", id, targetId: down, placement: "after" });
        },
      },
      {
        id: "dropped",
        title: gt({ context: "verb, give up on a request" })`Drop`,
        attributes: { destructive: true },
        run: () => change({ type: "close", id, status: "dropped" }),
      },
    );
    return actions;
  };

  const list = (
    <LegendList
      testID="project-responsibilities"
      renderScrollComponent={NativeScrollView}
      nestedScrollEnabled
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      data={items}
      extraData={{ sources, missing, marked }}
      keyExtractor={(item) => item.key}
      getItemType={(item) => item.type}
      estimatedItemSize={64}
      recycleItems
      {...(openedAt > 0 ? { initialScrollOffset: openedAt } : {})}
      onScroll={({ nativeEvent }) => {
        projectListOffsets.set(offsetKey, nativeEvent.contentOffset.y);
      }}
      // UIKit must inset content beneath the floating translucent iOS header.
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{
        paddingTop: 8,
        paddingBottom: Math.max(insets.bottom, 16) + 8,
      }}
      ListHeaderComponent={
        <View className="gap-2 px-4 pb-2">
          <SearchField
            autoFocus={false}
            inputRef={searchRef}
            accessibilityLabel={gt`Find anything in this project`}
            clearAccessibilityLabel={gt`Clear search`}
            placeholder={gt`Find anything in this project`}
            value={query}
            onChangeText={setQuery}
          />
          <OfflineNote sources={sources} />
        </View>
      }
      ListEmptyComponent={
        reads.includes("failed") ? (
          <Pressable
            accessibilityRole="button"
            className="items-center px-6 pt-6 active:opacity-60"
            onPress={() => {
              for (const { project } of sources) {
                const { environmentId, threadId } = project.chatRef;
                threadFamilies.refresh(appAtomRegistry, environmentId, threadId);
              }
            }}
          >
            <Text className="text-sm text-primary-text">{gt`Could not load threads. Retry`}</Text>
          </Pressable>
        ) : (
          <Text className="px-6 pt-6 text-center text-sm text-foreground-muted">
            {reads.includes("pending")
              ? gt`Loading…`
              : query.trim() === ""
                ? gt`What you ask for in this chat shows up here.`
                : gt`Nothing matches.`}
          </Text>
        )
      }
      renderItem={({ item }) => {
        if (item.type === "section") {
          return (
            <Text className="px-5 pt-4 pb-1 text-xs font-t3-medium text-foreground-muted">
              {responsibilitySectionText(item.section, m)}
            </Text>
          );
        }
        const source = sourceOf(item);
        if (source === undefined) return null;
        const isOwn = threadKey(source.project.chatRef) === threadKey(hostRef);
        const project = isOwn
          ? null
          : source.isConnected
            ? source.project.name
            : gt`${{ project: source.project.name }} (offline)`;
        if (item.type === "thread") {
          return (
            <ThreadRow
              item={item}
              source={source}
              project={project}
              selected={item.key === marked}
              onOpen={(target, title) => {
                mark(item);
                openThread(target, title);
              }}
            />
          );
        }
        const actions = actionsFor(item, source);
        return (
          <Menu
            shouldOpenOnLongPress
            title={item.view.entry.title}
            actions={actions.map(({ id, title: label, attributes }) => ({
              id,
              title: label,
              ...(attributes === undefined ? {} : { attributes }),
            }))}
            onPressAction={({
              nativeEvent,
            }: Parameters<NonNullable<MenuProps["onPressAction"]>>[0]) =>
              actions.find(({ id }) => id === nativeEvent.event)?.run()
            }
          >
            <EntryRow
              item={item}
              source={source}
              missing={missing}
              project={project}
              actions={actions}
              onPress={() => {
                mark(item);
                open(item, source);
              }}
              selected={item.key === marked}
            />
          </Menu>
        );
      }}
    />
  );

  return isInspector ? (
    <SheetPane surface="screen">
      <AppBar title={title} menus={menus} />
      <ScreenContent insetHorizontal>{list}</ScreenContent>
    </SheetPane>
  ) : (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader title={title} menus={menus} onClose={() => navigation.goBack()} />
      <ScreenContent>{list}</ScreenContent>
    </View>
  );
}

function Row(props: {
  readonly testID?: string;
  readonly mark: ReactNode;
  readonly title: string;
  readonly quiet: boolean;
  readonly line: ReactNode;
  /** What the line says, for screen readers. */
  readonly lineText: string;
  readonly project: string | null;
  readonly actions?: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly run: () => void;
  }>;
  /** The one on screen beside the list, or last opened from it. */
  readonly selected: boolean;
  readonly onPress: () => void;
}) {
  const { actions = [] } = props;
  return (
    <Pressable
      testID={props.testID}
      accessibilityRole="button"
      accessibilityLabel={[props.title, props.lineText, props.project].filter(Boolean).join(", ")}
      // A menu that opens by holding is out of a screen reader's reach.
      accessibilityActions={actions.map(({ id, title }) => ({ name: id, label: title }))}
      onAccessibilityAction={({ nativeEvent }) =>
        actions.find(({ id }) => id === nativeEvent.actionName)?.run()
      }
      accessibilityState={{ selected: props.selected }}
      className={cn(
        "mx-2 min-h-14 flex-row items-start gap-3 rounded-xl px-3 py-2.5 active:opacity-60",
        props.selected && "bg-thread-selected",
      )}
      onPress={props.onPress}
    >
      <View className="size-5 items-center justify-center">{props.mark}</View>
      <View className="min-w-0 flex-1 gap-0.5">
        <Text
          className={cn(
            "text-base",
            props.quiet ? "text-foreground-muted" : "font-t3-medium text-foreground",
          )}
          numberOfLines={props.quiet ? 1 : 2}
        >
          {props.title}
        </Text>
        {props.line}
        {props.project === null ? null : (
          <Text className="text-xs text-foreground-muted" numberOfLines={1}>
            {props.project}
          </Text>
        )}
      </View>
    </Pressable>
  );
}

function EntryRow(props: {
  readonly item: EntryItem;
  readonly source: LoadedResponsibilities;
  readonly missing: ReadonlySet<string>;
  readonly project: string | null;
  readonly actions: Parameters<typeof Row>[0]["actions"];
  readonly selected: boolean;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const formatTime = useMessageTimeFormatter();
  const m = useMessages();
  const { item, source, missing } = props;
  const { view } = item;
  const target = responsibilityTarget(view, { ...source.reach, missing });
  const lead = responsibilityLine(view, target, m);
  const time = lead.until === null ? null : formatTime(lead.until);
  const until =
    time === null ? null : gt({ context: "a task the user put off until then" })`Until ${{ time }}`;
  const line =
    until === null ? lead : { ...lead, text: lead.text === "" ? until : `${until} · ${lead.text}` };
  return (
    <Row
      testID={`responsibility:${view.entry.id}`}
      mark={
        line.since === null ? (
          <ResponsibilityStatusSymbol status={view.status} size={18} />
        ) : (
          <SubagentStatusDot tone="working" placement="sheet" halo />
        )
      }
      title={view.entry.title}
      quiet={isClosedResponsibility(view)}
      lineText={line.text}
      line={
        <Line
          line={line}
          isWhole={view.status === "not_picked_up"}
          environmentId={
            target.place.type === "chat"
              ? item.project.chatRef.environmentId
              : target.place.threadRef.environmentId
          }
        />
      }
      project={props.project}
      actions={props.actions}
      selected={props.selected}
      onPress={props.onPress}
    />
  );
}

function Line({
  line,
  isWhole,
  environmentId,
}: {
  readonly line: ResponsibilityLine;
  readonly environmentId: EnvironmentId;
  /** It says what the user has to do, so more of it shows. */
  readonly isWhole: boolean;
}) {
  return (
    <View className="flex-row items-baseline gap-1">
      <Text className="shrink text-sm text-foreground-muted" numberOfLines={isWhole ? 2 : 1}>
        {line.text}
      </Text>
      {line.at !== null ? (
        <Text className="shrink-0 text-sm text-foreground-muted">
          {"· "}
          <RelativeTime timestamp={line.at} />
        </Text>
      ) : line.since !== null ? (
        <Elapsed environmentId={environmentId} since={line.since} />
      ) : null}
    </View>
  );
}

function Elapsed(props: { readonly environmentId: EnvironmentId; readonly since: string }) {
  const m = useMessages();
  const locale = useFormattingLocale();
  const startedAtMs = Date.parse(props.since);
  const nowMs = useVisibleElapsedClock(props.environmentId, startedAtMs);
  return (
    <Text className="shrink-0 text-sm text-foreground-muted">
      {`· ${formatLiveDuration(Math.max(0, nowMs - startedAtMs), m, locale)}`}
    </Text>
  );
}

const GROUP_TONE: Record<CaptainThreadGroup, SubagentRowTone> = {
  failed: "failed",
  working: "working",
  waiting: "working",
  done: "completed",
  stopped: "stopped",
};

/** One thread nothing in the list accounts for, or one a search found. */
function ThreadRow(props: {
  readonly item: ThreadItem;
  readonly source: LoadedResponsibilities;
  readonly project: string | null;
  readonly selected: boolean;
  readonly onOpen: ReturnType<typeof useOpenResponsibility>["openThread"];
}) {
  const gt = useGT();
  const { item, source, onOpen } = props;
  const { row, group } = item;
  const { environmentId } = item.project.chatRef;
  const title = responsibilityThreadTitle(row) || gt`Untitled thread`;
  const remote = row.subagent?.remoteChild;
  const threadRef =
    row.childThreadId !== null ? { environmentId, threadId: row.childThreadId } : (remote ?? null);
  const text =
    group === "failed"
      ? gt({ context: "thread status" })`Failed`
      : group === "working"
        ? gt({ context: "thread status" })`Working`
        : group === "waiting"
          ? gt({ context: "thread status" })`Waiting`
          : group === "done"
            ? gt`Finished`
            : gt({ context: "thread status" })`Stopped`;
  const quiet = group === "done" || group === "stopped";
  return (
    <Row
      testID={`responsibility-thread:${row.key}`}
      mark={
        <SubagentStatusDot tone={GROUP_TONE[group]} placement="sheet" halo={group === "working"} />
      }
      title={title}
      quiet={quiet}
      lineText={text}
      line={<Text className="text-sm text-foreground-muted">{text}</Text>}
      project={props.project}
      selected={props.selected}
      onPress={() => {
        if (threadRef !== null) {
          onOpen(
            source.targetOf({
              environmentId: threadRef.environmentId,
              threadId: threadRef.threadId,
            }),
            title,
          );
        }
      }}
    />
  );
}
