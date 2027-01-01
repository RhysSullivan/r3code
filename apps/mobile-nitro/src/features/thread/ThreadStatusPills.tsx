import { useAtomValue } from "@effect/atom-react";
import { connectionErrorText } from "@t3tools/client-runtime/connection";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { composerQuestions } from "@t3tools/client-runtime/state/captain";
import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import { isAtomCommandInterrupted, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { deriveProviderExtensionStatuses } from "@t3tools/client-runtime/state/thread-execution";
import {
  connectionFloatingStatus,
  extensionStatusText,
  type FloatingStatusAction,
  type FloatingWorkingStatus,
  forceStopNotice,
  forceStopQuestion,
  threadFloatingStatus,
} from "@t3tools/client-runtime/state/thread-floating-status";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { Fragment, type ReactNode } from "react";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { orchestrationEnvironment } from "../../state/orchestration.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { environmentThreadDetails, environmentThreadShells } from "../../state/threads.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { GlassSurface } from "../../ui/GlassSurface.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, confirm, dismissKeyboard } from "../../ui/uikit.ts";
import { reconnectEnvironment } from "../settings/environmentActions.ts";
import { QueuedSegment } from "./QueueSheet.tsx";
import { openGoalSheet } from "./ThreadGoalSheet.tsx";
import { runGoalCommand, useThreadGoal } from "./threadGoal.ts";

const HEIGHT = 44;
const SEGMENT_LAYOUT = {
  height: HEIGHT,
  flexDirection: "row",
  alignItems: "center",
  gap: 8,
  paddingLeft: 12,
  paddingRight: 12,
} as const;
const STATUS_LAYOUT = {
  ...SEGMENT_LAYOUT,
  paddingLeft: 16,
  paddingRight: 16,
  flexShrink: 1,
  minWidth: 0,
} as const;

const forceStoppingFamily = Atom.family((_key: string) => Atom.make(false).pipe(Atom.keepAlive));
const selectExtensionStatuses = (structure: ThreadStructure | null) =>
  deriveProviderExtensionStatuses(structure);

async function forceStop(threadRef: ScopedThreadRef, runId: RunId | undefined) {
  const confirmed = await confirm({ ...forceStopQuestion(mNow), destructive: true });
  if (!confirmed) return;
  const stopping = forceStoppingFamily(scopedThreadKey(threadRef));
  appAtomRegistry.set(stopping, true);
  const { threadId } = threadRef;
  const result = await runAtomCommand(
    appAtomRegistry,
    orchestrationEnvironment.forceStopThread,
    {
      environmentId: threadRef.environmentId,
      // The run that ignored Stop, so a confirmation left open cannot hit a newer one.
      input: runId === undefined ? { threadId } : { threadId, runId },
    },
    { reportFailure: false },
  );
  appAtomRegistry.set(stopping, false);
  if (result._tag === "Failure") {
    if (!isAtomCommandInterrupted(result)) {
      alert(mNow(msg("Could not force stop the agent")), "");
    }
    return;
  }
  const notice = forceStopNotice(result.value, mNow);
  if (notice !== null) alert(notice.title, notice.message ?? "");
}

function useFloatingStatus(threadRef: ScopedThreadRef) {
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const { environmentId } = threadRef;
  const shell = useAtomValue(environmentThreadShells.quietThreadShellAtom(threadRef));
  const ready = useAtomValue(
    environmentThreadDetails.threadOutlineAtom(threadRef),
    (thread) => thread !== null,
  );
  const environment = useAtomValue(environmentPresentations.presentationAtom(environmentId));
  const runStop = useAtomValue(environmentThreadDetails.runStopAtom(threadRef));
  const permitted = useAtomValue(
    orchestrationEnvironment.forceStopThread.permissionAtom(environmentId),
  );
  const supported = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.threadForceStop === true,
  );
  const forceStopping = useAtomValue(forceStoppingFamily(scopedThreadKey(threadRef)));
  const requests = useAtomValue(environmentThreadDetails.pendingRequestsAtom(threadRef));
  const childInputs = useAtomValue(environmentThreadShells.childThreadInputsAtom(threadRef));
  const extensionText = extensionStatusText(
    useAtomValue(environmentThreadDetails.structureValueAtom(threadRef, selectExtensionStatuses)),
  );
  const goal = useThreadGoal(threadRef);
  const isCaptain = shell?.captain != null;
  const questions = requests?.userInputs ?? [];
  // A background Stop matters only while that work is still pending.
  const shownStop =
    runStop?.background && (shell?.pendingBackgroundTasks.length ?? 0) === 0 ? null : runStop;
  const extension =
    extensionText === null
      ? null
      : {
          label: extensionText.label,
          onPress: () => alert(extensionText.title, extensionText.detail),
        };
  const status = threadFloatingStatus(
    {
      connection:
        environment === null
          ? null
          : connectionFloatingStatus(
              {
                connectionError: connectionErrorText(environment.connection, m),
                connectionState: environment.connection.phase,
                environmentLabel: environment.entry.target.label,
                onReconnect: () => reconnectEnvironment(environmentId),
              },
              m,
            ),
      ready,
      runStop: shownStop,
      forceStop:
        permitted && supported
          ? { pending: forceStopping, onPress: () => void forceStop(threadRef, shownStop?.runId) }
          : null,
      requestOpen:
        (requests?.approvals.length ?? 0) > 0 ||
        (isCaptain ? composerQuestions(questions) : questions).length > 0,
      // A chat that hasn't started yet stays in the new chat's own composer.
      creation: null,
      childInputs: isCaptain ? [] : childInputs,
      onOpenChild: (child) => {
        dismissKeyboard();
        navigation.push("Thread", {
          environmentId: child.environmentId,
          threadId: child.id,
          title: child.title,
          subtitle: "",
        });
      },
      goal:
        goal === null
          ? null
          : {
              ...goal,
              onOpen: () => {
                dismissKeyboard();
                openGoalSheet(threadRef, goal.presentation.title);
              },
              onCommand: (command) => void runGoalCommand(threadRef, command),
            },
      extension,
    },
    m,
  );
  return { status, extension: status?.kind === "goal" ? extension : null };
}

function PillText(props: {
  readonly children: string;
  readonly muted?: boolean;
  /** Gives way first when the pill is too narrow. */
  readonly shrink?: boolean;
}) {
  const theme = useTheme();
  return (
    <Text
      fontSize={12}
      fontWeight={props.muted ? "regular" : "medium"}
      color={props.muted ? theme.muted : theme.foreground}
      numberOfLines={1}
      iosRenderer="core-text"
      ellipsizeMode="tail"
      layout={props.shrink ? { flexShrink: 1, minWidth: 0 } : { flexShrink: 0 }}
    >
      {props.children}
    </Text>
  );
}

function StatusLabel(props: { readonly status: FloatingWorkingStatus }) {
  const theme = useTheme();
  const { status } = props;
  switch (status.kind) {
    case "connection":
      return (
        <>
          <View
            layout={{ width: 8, height: 8, flexShrink: 0 }}
            style={{ background: theme.danger, cornerRadius: 4 }}
          />
          <PillText shrink>{status.label}</PillText>
        </>
      );
    case "stop":
      return (
        <>
          {status.unresponsive ? (
            <Icon name="exclamationmark.triangle" size={13} color={theme.warningForeground} />
          ) : (
            <ActivityIndicator layout={{ width: 16, height: 16, flexShrink: 0 }} />
          )}
          <PillText shrink>{status.label}</PillText>
        </>
      );
    case "goal": {
      const details = [status.usage, status.objective.replace(/\s+/gu, " ").trim()];
      return (
        <>
          <Icon name="target" size={13} color={theme.foreground} />
          <View layout={{ flexDirection: "row", flexShrink: 1, minWidth: 0 }}>
            <PillText>{status.label}</PillText>
            <PillText muted shrink>
              {details.map((detail) => (detail ? ` · ${detail}` : "")).join("")}
            </PillText>
          </View>
        </>
      );
    }
    case "extension":
      return (
        <>
          <PillText shrink>{status.label}</PillText>
          <Icon name="chevron.down" size={10} color={theme.foreground} />
        </>
      );
    case "child-input":
    case "preparing":
      return (
        <>
          <Icon
            name={status.kind === "preparing" ? "arrow.triangle.branch" : "text.bubble"}
            size={13}
            color={theme.foreground}
          />
          <PillText shrink>{status.label}</PillText>
        </>
      );
  }
}

function StatusAction(props: { readonly action: FloatingStatusAction }) {
  const { action } = props;
  return (
    <Pressable
      onPress={action.onPress}
      disabled={action.disabled}
      accessibilityTitle={action.accessibilityLabel}
      layout={{ ...SEGMENT_LAYOUT, flexShrink: 0 }}
      style={{ opacity: action.disabled ? 0.5 : 1 }}
    >
      <PillText>{action.label}</PillText>
    </Pressable>
  );
}

/**
 * apps/mobile's FloatingWorkingControl: one capsule above the composer with the thread's most
 * urgent status and the queue. Nothing to say, no capsule.
 */
export function ThreadStatusPills(props: {
  readonly threadRef: ScopedThreadRef;
  readonly queuedCount: number;
}) {
  const theme = useTheme();
  const { status, extension } = useFloatingStatus(props.threadRef);
  const segments: Array<{ readonly key: string; readonly node: ReactNode }> = [];
  if (status !== null) {
    const label = <StatusLabel status={status} />;
    segments.push({
      key: "status",
      node:
        "onPress" in status ? (
          <Pressable
            onPress={status.onPress}
            accessibilityTitle={
              "accessibilityLabel" in status ? status.accessibilityLabel : status.label
            }
            layout={STATUS_LAYOUT}
          >
            {label}
          </Pressable>
        ) : (
          <View layout={STATUS_LAYOUT}>{label}</View>
        ),
    });
    const actions =
      status.kind === "goal"
        ? status.actions
        : status.kind === "stop" && status.action !== null
          ? [status.action]
          : [];
    if (extension !== null) {
      segments.push({
        key: "extension",
        node: (
          <Pressable
            onPress={extension.onPress}
            layout={{ ...SEGMENT_LAYOUT, flexShrink: 1, maxWidth: "40%" }}
          >
            <PillText shrink>{extension.label}</PillText>
          </Pressable>
        ),
      });
    }
    for (const action of actions) {
      segments.push({ key: action.label, node: <StatusAction action={action} /> });
    }
  }
  if (props.queuedCount > 0) {
    segments.push({
      key: "queue",
      node: <QueuedSegment target={props.threadRef} count={props.queuedCount} />,
    });
  }
  if (segments.length === 0) return null;
  return (
    <View layout={{ flexDirection: "row", justifyContent: "center" }}>
      <GlassSurface
        cornerRadius={HEIGHT / 2}
        interactive
        layout={{ height: HEIGHT, flexDirection: "row", alignItems: "center", flexShrink: 1 }}
      >
        {segments.map(({ key, node }, index) => (
          <Fragment key={key}>
            {index === 0 ? null : (
              <View
                layout={{ width: 1, height: 16, flexShrink: 0 }}
                style={{ background: theme.border }}
              />
            )}
            {node}
          </Fragment>
        ))}
      </GlassSurface>
    </View>
  );
}
