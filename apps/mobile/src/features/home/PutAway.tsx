import { useGT } from "gt-react-native";
import { createContext } from "react";

import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { HomePageAction } from "./HomePageTitle";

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
  readonly testID: string;
}) {
  const gt = useGT();
  const { putAway } = props;
  if (putAway === null) return null;
  return (
    <HomePageAction
      pane={props.pane}
      icon="clock.arrow.circlepath"
      label={putAway.isShown ? props.backLabel : gt`Snoozed and settled`}
      selected={putAway.isShown}
      testID={props.testID}
      onPress={() => putAway.show(!putAway.isShown)}
    />
  );
}

/** Snoozed or Settled, above the rows that are. */
export function PutAwayHeading(props: { readonly pane: Pane; readonly of: "snoozed" | "settled" }) {
  const gt = useGT();
  return (
    <Text
      accessibilityRole="header"
      className={cn(
        "pt-2 pb-1 text-xs text-foreground-muted",
        props.pane === "sidebar" ? "px-3" : "px-5",
      )}
    >
      {props.of === "snoozed"
        ? gt({ context: "thread list section" })`Snoozed`
        : gt({ context: "thread list section" })`Settled`}
    </Text>
  );
}
