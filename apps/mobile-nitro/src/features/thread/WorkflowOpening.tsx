import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadOutline } from "@t3tools/client-runtime/state/models";
import {
  resolveWorkflowOpening,
  type RuntimeSubagent,
  type WorkflowOpening as WorkflowOpeningValue,
  workflowOpeningHeadline,
  workflowOpeningParentThreadId,
} from "@t3tools/client-runtime/state/subagentRuntime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";
import { type ReactNode, useMemo, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { environmentThreadDetails } from "../../state/threads.ts";
import { TABULAR_FONT } from "../../ui/fonts.ts";
import { OutputText } from "../../ui/OutputText.tsx";
import { firstLines } from "../../ui/outputSpans.ts";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { openThreadLink } from "./MessageMarkdown.tsx";
import { useSubagentProvider } from "./SubagentMeta.tsx";
import { WorkflowMemberRow } from "./ThreadWorkflowGroup.tsx";
import { scriptSpans } from "./WorkRowDetail.tsx";

const FOLDED_SCRIPT_LINES = 10;
const NO_THREAD_ATOM = Atom.make<EnvironmentThreadOutline | null>(null);
const OPENING_LAYOUT = { paddingLeft: 20, paddingRight: 20, marginBottom: 20, gap: 12 } as const;
const HEADLINE_LAYOUT = { flexDirection: "row", alignItems: "flex-start", gap: 8 } as const;
const HEADLINE_TEXT_LAYOUT = { flex: 1, minWidth: 0, gap: 2 } as const;
const PHASE_LAYOUT = { paddingLeft: 4, paddingRight: 4, paddingTop: 4 } as const;
const SCRIPT_LAYOUT = {
  paddingLeft: 12,
  paddingRight: 12,
  paddingTop: 10,
  paddingBottom: 10,
} as const;

function useWorkflowOpening(ref: ScopedThreadRef): WorkflowOpeningValue | null {
  const m = useMessages();
  const thread = useAtomValue(environmentThreadDetails.threadOutlineAtom(ref));
  const parentId =
    thread === null
      ? null
      : workflowOpeningParentThreadId({
          thread: thread.projection.thread,
          messages: thread.projection.messages,
        });
  // The coordinator's row, with the workflow's members, lives on the parent thread.
  const parentSubagents = useAtomValue(
    parentId === null
      ? NO_THREAD_ATOM
      : environmentThreadDetails.threadOutlineAtom(scopeThreadRef(ref.environmentId, parentId)),
    (parent) => parent?.projection.subagents ?? null,
  );
  return thread === null || parentId === null
    ? null
    : resolveWorkflowOpening(
        {
          thread: thread.projection.thread,
          messages: thread.projection.messages,
          parentSubagents,
        },
        m,
      );
}

/**
 * apps/mobile's ThreadWorkflowOpening: a workflow's thread opens with its plan, not with the
 * script as a message. Mount it only for a message that is such a script: it reads the thread.
 */
export function WorkflowOpening(props: {
  readonly threadRef: ScopedThreadRef;
  readonly messageId: string;
  /** The message as usual, for a script that opens no workflow. */
  readonly children: ReactNode;
}) {
  const theme = useTheme();
  const m = useMessages();
  const opening = useWorkflowOpening(props.threadRef);
  if (opening === null || opening.messageId !== props.messageId) return props.children;
  const headline = workflowOpeningHeadline(opening, m);
  return (
    <View layout={OPENING_LAYOUT}>
      <View layout={HEADLINE_LAYOUT}>
        <View layout={HEADLINE_TEXT_LAYOUT}>
          <Text fontSize={12} fontWeight="medium" color={theme.muted}>
            {m(msg("Workflow started"))}
          </Text>
          <Text fontSize={14} fontWeight="medium" color={theme.foreground} numberOfLines={1}>
            {headline.title}
          </Text>
          {headline.description ? (
            <Text fontSize={13} color={theme.muted}>
              {headline.description}
            </Text>
          ) : null}
        </View>
        {headline.agents ? (
          <Text fontSize={12} font={TABULAR_FONT} color={theme.muted}>
            {headline.agents}
          </Text>
        ) : null}
      </View>
      {opening.driver !== null && opening.providerInstanceId !== null ? (
        <WorkflowMembers
          threadRef={props.threadRef}
          group={opening.group}
          coordinator={{ driver: opening.driver, providerInstanceId: opening.providerInstanceId }}
        />
      ) : null}
      <WorkflowScript script={opening.script} />
    </View>
  );
}

function WorkflowMembers(props: {
  readonly threadRef: ScopedThreadRef;
  readonly group: WorkflowOpeningValue["group"];
  readonly coordinator: Pick<OrchestrationV2Subagent, "driver" | "providerInstanceId">;
}) {
  const theme = useTheme();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const { threadRef, group } = props;
  const { environmentId } = threadRef;
  const provider = useSubagentProvider(environmentId, props.coordinator);
  const row = (member: RuntimeSubagent) => (
    <WorkflowMemberRow
      key={member.id}
      environmentId={environmentId}
      member={member}
      provider={provider}
      stem={null}
      opensUnlisted
      onOpen={(threadId) => openThreadLink(navigation, threadRef, { environmentId, threadId })}
    />
  );
  return (
    <>
      {group?.phases.map((phase) =>
        phase.members.length === 0 ? null : (
          <View key={phase.index}>
            <Text fontSize={12} fontWeight="medium" color={theme.muted} layout={PHASE_LAYOUT}>
              {`${phase.title} · ${phase.settledCount}/${phase.members.length}`}
            </Text>
            {phase.members.map(row)}
          </View>
        ),
      )}
      {group?.unphasedMembers.map(row)}
    </>
  );
}

function WorkflowScript(props: { readonly script: string }) {
  const theme = useTheme();
  const m = useMessages();
  const [expanded, setExpanded] = useState(false);
  const script = props.script.trimEnd();
  const lines = script.split("\n");
  const canFold = lines.length > FOLDED_SCRIPT_LINES;
  // All of it is highlighted, so the shown part keeps its colors inside an open template.
  const spans = useMemo(() => scriptSpans(script, theme), [script, theme]);
  return (
    <View layout={{ gap: 4 }}>
      <View layout={SCRIPT_LAYOUT} style={{ background: theme.subtle, cornerRadius: 8 }}>
        <OutputText
          spans={canFold && !expanded ? firstLines(spans, FOLDED_SCRIPT_LINES) : spans}
          maxHeight={Number.MAX_SAFE_INTEGER}
        />
      </View>
      {canFold ? (
        <Pressable
          onPress={() => setExpanded(!expanded)}
          layout={{ alignSelf: "flex-start", paddingTop: 4, paddingBottom: 4 }}
        >
          <Text fontSize={13} fontWeight="medium" color={theme.muted}>
            {expanded
              ? m(msg({ context: "collapses the workflow script" })`Show less`)
              : m(msg("Show full script"))}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}
