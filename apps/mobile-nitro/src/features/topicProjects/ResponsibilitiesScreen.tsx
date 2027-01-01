import { useAtom } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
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
import type { CaptainThreadGroup } from "@t3tools/client-runtime/state/captain";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { TopicProject } from "@t3tools/client-runtime/topic-projects";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  isClosedResponsibility,
  type ResponsibilityStatus,
} from "@t3tools/contracts/responsibility";
import { formatMessageTimestamp } from "@t3tools/shared/messageTimestamp";
import { formatLiveDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { type Msg, msg, part, plural } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";
import { type ReactNode, useState } from "react";

import { useFormattingLocale, useMessages } from "../../i18n/messages.ts";
import { useElapsedClock } from "../../lib/useSecondClock.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { threadEnvironment, threadFamilies } from "../../state/threads.ts";
import { ContextMenu, type MenuEntry } from "../../ui/ContextMenu.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { type MenuItem, NavigationBar } from "../../ui/NavigationBar.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { RelativeTimeText } from "../../ui/RelativeTimeText.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { rem, useTextRoles } from "../../ui/typography.ts";
import { confirm, prompt } from "../../ui/uikit.ts";
import { SubagentStatusDot } from "../thread/SubagentMeta.tsx";
import type { SubagentRowTone } from "../thread/threadAgentsPresentation.ts";
import { projectListItemsAtom } from "../../state/projectList.ts";
import { type LoadedResponsibilities, ResponsibilitySources } from "./ResponsibilitySources.tsx";
import { changeProjectResponsibility } from "./topicProjectActions.ts";
import { useOpenResponsibility } from "./useOpenResponsibility.ts";
import { useOfflineProjectMachines, useResponsibilityScope } from "./useTopicProjects.ts";

type EntryItem = Extract<ResponsibilityPanelItem, { readonly type: "entry" }>;
type ThreadItem = Extract<ResponsibilityPanelItem, { readonly type: "thread" }>;
type Action = MenuEntry & { readonly run: () => void };

interface ScreenProps {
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
export function ResponsibilitiesScreen(props: ScreenProps) {
  return (
    <ResponsibilitySources scope={useResponsibilityScope(props.project, props.hostRef)}>
      {(sources) => <ResponsibilityList {...props} sources={sources} />}
    </ResponsibilitySources>
  );
}

function ResponsibilityList(
  props: ScreenProps & { readonly sources: ReadonlyArray<LoadedResponsibilities> },
) {
  const { hostRef, sources, isInspector } = props;
  const m = useMessages();
  const theme = useTheme();
  const size = useTextRoles();
  const [query, setQuery] = useState("");
  const { items, inProgress } = responsibilityPanel({ sources, query });
  const { missing, open, openPlace, openThread } = useOpenResponsibility(hostRef, isInspector);
  const hostKey = scopedThreadKey(hostRef);
  const [marks, setMarks] = useAtom(projectListItemsAtom);
  const marked = marks.get(hostKey);
  const mark = ({ key }: EntryItem | ThreadItem) => setMarks(new Map(marks).set(hostKey, key));
  // Opens where the user left it.
  const [openedAt] = useState(() => (marked === undefined ? null : { key: marked }));
  const reads = sources.map(({ familyRead }) => familyRead);
  const host = sources.find(({ project }) => scopedThreadKey(project.chatRef) === hostKey);
  const working = host?.rows.filter(({ active }) => active).length ?? 0;
  const stopAll = async () => {
    const confirmed = await confirm({
      title: m(msg("Stop everything in this project?")),
      message: m(
        msg`${plural(
          { count: working },
          {
            "=0": "This stops the captain. Write to it to go on.",
            one: part`This stops the captain and the ${{ count: working }} thread that is working. Write to the captain to go on.`,
            other: part`This stops the captain and the ${{ count: working }} threads that are working. Write to the captain to go on.`,
          },
        )}`,
      ),
      confirmText: m(msg("Stop everything")),
      destructive: true,
    });
    if (!confirmed) return;
    void runAtomCommand(
      appAtomRegistry,
      threadEnvironment.interruptTurn,
      { environmentId: hostRef.environmentId, input: { threadId: hostRef.threadId } },
      { label: "project stop" },
    );
  };
  const barActions: MenuItem[] =
    host?.canEdit === true && host.isBusy
      ? [
          {
            id: "stop",
            title: m(msg("Stop everything…")),
            icon: "stop.fill",
            destructive: true,
            onPress: () => void stopAll(),
          },
        ]
      : [];

  /** The threads and the message behind an entry, then what can be done to it by hand. */
  const actionsFor = (item: EntryItem, source: LoadedResponsibilities): ReadonlyArray<Action> => {
    const { entry, handlers } = item.view;
    const { id } = entry;
    const { slug, chatRef } = item.project;
    const change = (next: Parameters<typeof changeProjectResponsibility>[2]) =>
      void changeProjectResponsibility(chatRef.environmentId, slug, next);
    const actions: Action[] = handlers.flatMap((handler) => {
      const { threadRef } = handler;
      if (threadRef === null) return [];
      const name = responsibilityHandlerName(handler, m);
      return [
        {
          id: `thread:${handler.key}`,
          title: m(msg`Open ${{ name }}`),
          run: () => openThread(source.targetOf(threadRef), name),
        },
      ];
    });
    const request = responsibilityRequest(entry, item.project);
    if (request !== null && source.reach.canOpen(request.threadRef, "message")) {
      actions.push({
        id: "request",
        title: m(msg("Go to what you wrote")),
        run: () => openPlace(request, source, false, entry),
      });
    }
    if (!source.canEdit) return actions;
    const closed = isClosedResponsibility(entry);
    const rename = async () => {
      const value = await prompt({
        title: m(msg({ context: "verb, change a title" })`Rename`),
        initialValue: entry.title,
        confirmText: m(msg("Save")),
      });
      const next = value?.trim() ?? "";
      if (next !== "" && next !== entry.title) change({ type: "rename", id, title: next });
    };
    actions.push(
      closed
        ? {
            id: "reopen",
            title: m(msg({ context: "verb, make a finished item open again" })`Reopen`),
            run: () => change({ type: "reopen", id }),
          }
        : {
            id: "done",
            title: m(msg("Mark done")),
            run: () => change({ type: "close", id, status: "done" }),
          },
      {
        id: "rename",
        title: m(msg({ context: "verb, change a title" })`Rename`),
        run: () => void rename(),
      },
    );
    if (closed) return actions;
    const { up, down } = responsibilityNeighbors(items, item.key);
    actions.push(
      {
        id: "up",
        title: m(msg("Move up")),
        disabled: up === null,
        run: () => {
          if (up !== null) change({ type: "move", id, targetId: up, placement: "before" });
        },
      },
      {
        id: "down",
        title: m(msg("Move down")),
        disabled: down === null,
        run: () => {
          if (down !== null) change({ type: "move", id, targetId: down, placement: "after" });
        },
      },
      {
        id: "dropped",
        title: m(msg({ context: "verb, give up on a request" })`Drop`),
        destructive: true,
        run: () => change({ type: "close", id, status: "dropped" }),
      },
    );
    return actions;
  };

  const emptyText = reads.includes("pending")
    ? m(msg("Loading…"))
    : query.trim() === ""
      ? m(msg("What you ask for in this chat shows up here."))
      : m(msg("Nothing matches."));
  const reload = () => {
    for (const { project } of sources) {
      const { environmentId, threadId } = project.chatRef;
      threadFamilies.refresh(appAtomRegistry, environmentId, threadId);
    }
  };

  const drawItem = (item: ResponsibilityPanelItem) => {
    if (item.type === "section") {
      return (
        <Text
          key={item.key}
          fontSize={size("label")}
          fontWeight="medium"
          color={theme.muted}
          layout={{ paddingLeft: 20, paddingRight: 20, paddingTop: 16, paddingBottom: 4 }}
        >
          {responsibilitySectionText(item.section, m)}
        </Text>
      );
    }
    const source = sources.find(({ project }) => project.key === item.project.key);
    if (source === undefined) return null;
    const isOwn = scopedThreadKey(source.project.chatRef) === hostKey;
    const project = isOwn
      ? null
      : source.isConnected
        ? source.project.name
        : m(msg`${{ project: source.project.name }} (offline)`);
    if (item.type === "thread") {
      return (
        <ThreadRow
          key={item.key}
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
    return (
      <ContextMenu
        key={item.key}
        title={item.view.entry.title}
        items={() => actionsFor(item, source)}
        onSelect={(id) =>
          actionsFor(item, source)
            .find((action) => action.id === id)
            ?.run()
        }
      >
        <EntryRow
          item={item}
          source={source}
          missing={missing}
          project={project}
          selected={item.key === marked}
          onPress={() => {
            mark(item);
            open(item, source);
          }}
        />
      </ContextMenu>
    );
  };

  return (
    <View
      layout={{ flex: 1 }}
      style={{ background: isInspector ? theme.screen : theme.sheetSolid }}
    >
      <NavigationBar
        itemStyle="standard"
        title={{ text: responsibilityPanelTitle({ inProgress }, m) }}
        search={{
          placeholder: m(msg("Find anything in this project")),
          onChange: setQuery,
        }}
        {...(barActions.length === 0
          ? {}
          : { menu: { title: m(msg("More actions")), items: barActions } })}
      />
      <ScrollPage lazy paddingTop={8} paddingBottom={24} scrollTo={openedAt}>
        <OfflineNote key="offline" sources={sources} />
        {items.length > 0 ? (
          items.map(drawItem)
        ) : reads.includes("failed") ? (
          <Pressable key="failed" onPress={reload}>
            <Text
              fontSize={size("footnote")}
              color={theme.primaryText}
              textAlign="center"
              layout={{ paddingLeft: 24, paddingRight: 24, paddingTop: 24, paddingBottom: 12 }}
            >
              {m(msg("Could not load threads. Retry"))}
            </Text>
          </Pressable>
        ) : (
          <Text
            key="empty"
            fontSize={size("footnote")}
            color={theme.muted}
            textAlign="center"
            numberOfLines={0}
            layout={{ paddingLeft: 24, paddingRight: 24, paddingTop: 24 }}
          >
            {emptyText}
          </Text>
        )}
      </ScrollPage>
    </View>
  );
}

/** Says which machines are away, so that nothing from them seems to be gone or up to date. */
export function OfflineNote(props: { readonly sources: ReadonlyArray<LoadedResponsibilities> }) {
  const m = useMessages();
  const theme = useTheme();
  const size = useTextRoles();
  const { sources } = props;
  return useOfflineProjectMachines().flatMap(({ environmentId, label, isKnown }) => {
    const projects = sources
      .flatMap(({ project }) =>
        project.chatRef.environmentId === environmentId ? [project.name] : [],
      )
      .join(", ");
    // The list of one project is about its own machine alone.
    if (projects === "" && (isKnown || sources.length === 1)) return [];
    return [
      <Text
        key={environmentId}
        fontSize={size("footnote")}
        color={theme.muted}
        numberOfLines={0}
        layout={{ paddingLeft: 20, paddingRight: 20, paddingTop: 8 }}
      >
        {isKnown
          ? m(msg`${{ machine: label }} is offline. Shown as last seen: ${{ projects }}.`)
          : m(msg`${{ machine: label }} is offline. Its projects are not shown.`)}
      </Text>,
    ];
  });
}

const SYMBOLS: Record<ResponsibilityStatus, string> = {
  not_picked_up: "exclamationmark.circle.fill",
  in_progress: "circle.inset.filled",
  built: "circle.dashed",
  not_started: "circle",
  done: "checkmark.circle",
  dropped: "slash.circle",
};

function Row(props: {
  readonly mark: ReactNode;
  readonly title: string;
  readonly quiet: boolean;
  readonly line: ReactNode;
  readonly project: string | null;
  /** The one on screen beside the list, or last opened from it. */
  readonly selected: boolean;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  const size = useTextRoles();
  return (
    <Pressable
      onPress={props.onPress}
      layout={{
        flexDirection: "row",
        alignItems: "flex-start",
        gap: rem(0.75),
        minHeight: rem(3.5),
        marginLeft: 8,
        marginRight: 8,
        paddingLeft: rem(0.75),
        paddingRight: rem(0.75),
        paddingTop: 10,
        paddingBottom: 10,
      }}
      style={{
        cornerRadius: rem(0.75),
        ...(props.selected ? { background: theme.threadSelected } : {}),
      }}
    >
      <View layout={{ width: 20, height: 20, alignItems: "center", justifyContent: "center" }}>
        {props.mark}
      </View>
      <View layout={{ flex: 1, gap: 2 }}>
        <Text
          fontSize={size("body")}
          fontWeight={props.quiet ? "regular" : "medium"}
          color={props.quiet ? theme.muted : theme.foreground}
          numberOfLines={props.quiet ? 1 : 2}
          ellipsizeMode="tail"
        >
          {props.title}
        </Text>
        {props.line}
        {props.project === null ? null : (
          <Text fontSize={size("label")} color={theme.muted} numberOfLines={1} ellipsizeMode="tail">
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
  readonly selected: boolean;
  readonly onPress: () => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const { item, source, missing } = props;
  const { view } = item;
  const target = responsibilityTarget(view, { ...source.reach, missing });
  const lead = responsibilityLine(view, target, m);
  const until =
    lead.until === null
      ? null
      : m(
          msg({
            context: "a task the user put off until then",
          })`Until ${{ time: formatMessageTimestamp(lead.until) }}`,
        );
  const line =
    until === null ? lead : { ...lead, text: lead.text === "" ? until : `${until} · ${lead.text}` };
  return (
    <Row
      mark={
        line.since === null ? (
          <Icon
            name={SYMBOLS[view.status]}
            size={18}
            // Only what waits for the user, or was missed, has a color.
            color={view.status === "not_picked_up" ? theme.warningForeground : theme.iconMuted}
          />
        ) : (
          <SubagentStatusDot tone="working" />
        )
      }
      title={view.entry.title}
      quiet={isClosedResponsibility(view)}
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
      selected={props.selected}
      onPress={props.onPress}
    />
  );
}

function Line(props: {
  readonly line: ResponsibilityLine;
  readonly environmentId: EnvironmentId;
  /** It says what the user has to do, so more of it shows. */
  readonly isWhole: boolean;
}) {
  const { line } = props;
  const theme = useTheme();
  const size = useTextRoles()("footnote");
  return (
    <View layout={{ flexDirection: "row", alignItems: "flex-end", gap: 4 }}>
      <Text
        fontSize={size}
        color={theme.muted}
        numberOfLines={props.isWhole ? 2 : 1}
        ellipsizeMode="tail"
        layout={{ flexShrink: 1 }}
      >
        {line.text}
      </Text>
      {line.at !== null ? (
        <>
          <Text fontSize={size} color={theme.muted}>
            ·
          </Text>
          <RelativeTimeText timestamp={line.at} fontSize={size} color={theme.muted} />
        </>
      ) : line.since !== null ? (
        <Elapsed environmentId={props.environmentId} since={line.since} />
      ) : null}
    </View>
  );
}

function Elapsed(props: { readonly environmentId: EnvironmentId; readonly since: string }) {
  const m = useMessages();
  const theme = useTheme();
  const size = useTextRoles();
  const locale = useFormattingLocale();
  const startedAtMs = Date.parse(props.since);
  const nowMs = useElapsedClock(props.environmentId, startedAtMs);
  return (
    <Text fontSize={size("footnote")} color={theme.muted}>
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

const GROUP_TEXT: Record<CaptainThreadGroup, string | Msg> = {
  failed: msg({ context: "thread status" })`Failed`,
  working: msg({ context: "thread status" })`Working`,
  waiting: msg({ context: "thread status" })`Waiting`,
  done: msg("Finished"),
  stopped: msg({ context: "thread status" })`Stopped`,
};

/** One thread nothing in the list accounts for, or one a search found. */
function ThreadRow(props: {
  readonly item: ThreadItem;
  readonly source: LoadedResponsibilities;
  readonly project: string | null;
  readonly selected: boolean;
  readonly onOpen: ReturnType<typeof useOpenResponsibility>["openThread"];
}) {
  const m = useMessages();
  const theme = useTheme();
  const size = useTextRoles();
  const { item, source, onOpen } = props;
  const { row, group } = item;
  const { environmentId } = item.project.chatRef;
  const title = responsibilityThreadTitle(row) || m(msg("Untitled thread"));
  const remote = row.subagent?.remoteChild;
  const threadRef =
    row.childThreadId !== null ? { environmentId, threadId: row.childThreadId } : (remote ?? null);
  return (
    <Row
      mark={<SubagentStatusDot tone={GROUP_TONE[group]} />}
      title={title}
      quiet={group === "done" || group === "stopped"}
      line={
        <Text fontSize={size("footnote")} color={theme.muted}>
          {m(GROUP_TEXT[group])}
        </Text>
      }
      project={props.project}
      selected={props.selected}
      onPress={() => {
        if (threadRef === null) return;
        const { environmentId: at, threadId } = threadRef;
        onOpen(source.targetOf({ environmentId: at, threadId }), title);
      }}
    />
  );
}
