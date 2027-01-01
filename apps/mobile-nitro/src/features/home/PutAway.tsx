import { msg } from "gt-i18n";
import { createContext } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { useTheme } from "../../ui/theme.ts";
import { rem, useTextRoles } from "../../ui/typography.ts";
import { HomePageAction } from "./HomePageTitle.tsx";

type Pane = "screen" | "sidebar";

/** What is snoozed or settled takes the place of its list while it is shown. */
export interface PutAway {
  readonly isShown: boolean;
  readonly show: (shows: boolean) => void;
}

/** The thread list's own, for the title of Threads in the sidebar. Null while there is nothing. */
export const ThreadsPutAwayContext = createContext<PutAway | null>(null);

/** Beside the name of a page. */
export function PutAwayPageAction(props: {
  readonly pane: Pane;
  readonly putAway: PutAway | null;
  readonly backLabel: string;
}) {
  const m = useMessages();
  const { putAway } = props;
  if (putAway === null) return null;
  return (
    <HomePageAction
      pane={props.pane}
      icon="clock.arrow.circlepath"
      label={putAway.isShown ? props.backLabel : m(msg("Snoozed and settled"))}
      selected={putAway.isShown}
      onPress={() => putAway.show(!putAway.isShown)}
    />
  );
}

/** Snoozed or Settled, above the rows that are. */
export function PutAwayHeading(props: { readonly pane: Pane; readonly of: "snoozed" | "settled" }) {
  const m = useMessages();
  const theme = useTheme();
  const textSize = useTextRoles();
  const inset = rem(props.pane === "sidebar" ? 0.75 : 1.25);
  return (
    <View
      layout={{
        paddingTop: rem(0.5),
        paddingBottom: rem(0.25),
        paddingLeft: inset,
        paddingRight: inset,
      }}
    >
      <Text fontSize={textSize("label")} color={theme.muted}>
        {props.of === "snoozed"
          ? m(msg({ context: "thread list section" })`Snoozed`)
          : m(msg({ context: "thread list section" })`Settled`)}
      </Text>
    </View>
  );
}
