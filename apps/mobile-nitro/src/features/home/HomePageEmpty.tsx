import { Text, View } from "nitro-ui-renderer";

import { useTheme } from "../../ui/theme.ts";
import { rem, useTextRoles } from "../../ui/typography.ts";

/** Stands in a page of Home, or in place of a section's rows, that has none. */
export function HomePageEmpty(props: { readonly title: string; readonly detail: string }) {
  const theme = useTheme();
  const textSize = useTextRoles();
  return (
    <View layout={{ alignItems: "center", padding: rem(2) }}>
      <Text
        fontSize={textSize("title")}
        fontWeight="bold"
        color={theme.foreground}
        textAlign="center"
        numberOfLines={0}
      >
        {props.title}
      </Text>
      <Text
        fontSize={textSize("body")}
        lineHeight={Math.round(textSize("body") * 1.5)}
        color={theme.muted}
        textAlign="center"
        numberOfLines={0}
        layout={{ marginTop: rem(0.5) }}
      >
        {props.detail}
      </Text>
    </View>
  );
}
