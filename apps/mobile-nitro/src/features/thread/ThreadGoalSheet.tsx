import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T3UIKit } from "app-t3uikit";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { useEffect } from "react";
import { renderRoot, Text, View, ViewController } from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { copyText } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { rem, useTextRoles } from "../../ui/typography.ts";
import { runGoalCommand, useThreadGoal } from "./threadGoal.ts";

const targetAtom = Atom.make<ScopedThreadRef | null>(null).pipe(Atom.keepAlive);

let native: T3UIKit | undefined;
const uikit = () => (native ??= new T3UIKit());
let sheet: ViewController | undefined;

/** apps/mobile's ThreadGoalSheet: the whole objective, what it used, and what to do with it. */
function ThreadGoal(props: { readonly threadRef: ScopedThreadRef }) {
  const { threadRef } = props;
  const theme = useTheme();
  const m = useMessages();
  const size = useTextRoles();
  const goal = useThreadGoal(threadRef);
  const gone = goal === null;
  // The sheet is native, so it has to be told when the agent's goal ended under it.
  useEffect(() => {
    if (gone) uikit().dismissSheet();
  }, [gone]);
  if (goal === null) return null;
  const { objective, usage } = goal.presentation;
  const run = (command: Parameters<typeof runGoalCommand>[1]) => {
    uikit().dismissSheet();
    void runGoalCommand(threadRef, command);
  };
  return (
    <ScrollPage
      gap={20}
      paddingHorizontal={20}
      paddingTop={12}
      paddingBottom={24}
      background={theme.sheet}
    >
      <GroupedSection key="objective" title={m(msg("Goal objective"))}>
        <Text
          fontSize={size("body")}
          color={theme.foreground}
          numberOfLines={0}
          layout={{
            paddingLeft: rem(1),
            paddingRight: rem(1),
            paddingTop: rem(0.75),
            paddingBottom: rem(0.75),
          }}
        >
          {objective}
        </Text>
      </GroupedSection>
      {usage === null ? null : (
        <GroupedSection key="usage" title={m(msg("Usage"))}>
          <View
            layout={{
              flexDirection: "row",
              alignItems: "center",
              gap: rem(0.625),
              paddingLeft: rem(1),
              paddingRight: rem(1),
              paddingTop: rem(0.75),
              paddingBottom: rem(0.75),
            }}
          >
            <Icon name="chart.bar.xaxis" size={15} color={theme.muted} />
            <Text
              fontSize={size("body")}
              color={theme.foreground}
              numberOfLines={0}
              layout={{ flex: 1 }}
            >
              {usage}
            </Text>
          </View>
        </GroupedSection>
      )}
      <GroupedSection key="actions">
        <GroupedRow
          icon="doc.on.doc"
          title={m(msg("Copy goal"))}
          onPress={() => copyText(objective)}
        />
        {goal.canResume ? (
          <GroupedRow
            icon="play"
            title={m(msg("Resume goal"))}
            disabled={goal.disabled}
            onPress={() => run("/goal resume")}
          />
        ) : null}
        {goal.canClear ? (
          <GroupedRow
            icon="trash"
            title={m(msg("Clear goal"))}
            tint={theme.danger}
            disabled={goal.disabled}
            onPress={() => run("/goal clear")}
          />
        ) : null}
      </GroupedSection>
    </ScrollPage>
  );
}

function GoalContent() {
  const target = useAtomValue(targetAtom);
  return target === null ? null : <ThreadGoal threadRef={target} />;
}

/** Opens the goal in a native sheet. Its React root is created once and reused. */
export function openGoalSheet(target: ScopedThreadRef, title: string): void {
  appAtomRegistry.set(targetAtom, target);
  if (sheet === undefined) {
    sheet = new ViewController();
    renderRoot(
      <RegistryContext.Provider value={appAtomRegistry}>
        <GoalContent />
      </RegistryContext.Provider>,
      sheet,
    );
  }
  uikit().presentSheet(
    sheet,
    title || mNow(msg("Goal objective")),
    "",
    true,
    () => {},
    () => appAtomRegistry.set(targetAtom, null),
  );
}
