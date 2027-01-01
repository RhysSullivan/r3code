import { foldSearchText } from "@t3tools/shared/path";
import { type ReactNode, useState } from "react";
import { ScrollView, TextInput, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListSection } from "../../components/ui/ListSection";

const ROWS_BEFORE_SCROLL = 6;
const ROWS_PAGE = 30;

type CatalogEntry = { readonly id: string; readonly name: string };

/**
 * Searchable pick from a provider catalog, such as its models or voices, by name or id. A long one
 * scrolls in an area of its own, so the settings below stay near, and keeps the choice in view.
 */
export function CatalogPicker<Entry extends CatalogEntry>({
  items,
  value,
  onChange,
  disabled = false,
  title,
  footer,
  searchLabel,
  placeholder,
  empty,
  describe,
}: {
  items: ReadonlyArray<Entry>;
  value: string;
  onChange: (entry: Entry) => void;
  disabled?: boolean;
  title?: string;
  footer?: string | undefined;
  searchLabel: string;
  placeholder: string;
  empty: ReactNode;
  /** The line under each name; model slugs by default. */
  describe?: (entry: Entry) => string | undefined;
}) {
  const [query, setQuery] = useState("");
  const [mounted, setMounted] = useState(ROWS_PAGE);
  const needle = foldSearchText(query.trim());
  const selected = items.find((entry) => entry.id === value);
  const matches = items.filter((entry) =>
    foldSearchText(`${entry.name} ${entry.id}`).includes(needle),
  );
  const shown = matches.slice(0, mounted);
  const row = (entry: Entry) => {
    const description = describe ? describe(entry) : entry.id;
    return (
      <ListChoiceRow
        key={entry.id}
        label={entry.name}
        {...(description && description !== entry.name ? { description } : {})}
        selected={entry.id === value}
        separated
        disabled={disabled}
        onPress={() => onChange(entry)}
      />
    );
  };
  return (
    <ListSection {...(title ? { title } : {})} {...(footer ? { footer } : {})}>
      <View className="px-4 py-3">
        <TextInput
          accessibilityLabel={searchLabel}
          placeholder={placeholder}
          autoCapitalize="none"
          autoCorrect={false}
          editable={!disabled}
          value={query}
          onChangeText={setQuery}
          className="rounded-lg bg-background px-3 py-2 text-foreground"
        />
      </View>
      {selected && !shown.some((entry) => entry.id === selected.id) ? row(selected) : null}
      {matches.length > ROWS_BEFORE_SCROLL ? (
        <ScrollView
          nestedScrollEnabled
          // At its edge, a drag moves the page instead of bouncing here.
          bounces={false}
          keyboardShouldPersistTaps="handled"
          style={{ maxHeight: 320 }}
          scrollEventThrottle={100}
          onScroll={({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } }) => {
            const left = contentSize.height - contentOffset.y - layoutMeasurement.height;
            if (left < layoutMeasurement.height) setMounted(shown.length + ROWS_PAGE);
          }}
        >
          {shown.map(row)}
        </ScrollView>
      ) : (
        shown.map(row)
      )}
      {matches.length === 0 ? (
        <Separated>
          <Text className="px-4 py-3 text-sm text-foreground-muted">{empty}</Text>
        </Separated>
      ) : null}
    </ListSection>
  );
}

/** A hairline above a row that has no `separated` prop of its own. */
function Separated({ children }: { children: ReactNode }) {
  return <View className="border-t border-border-subtle">{children}</View>;
}
