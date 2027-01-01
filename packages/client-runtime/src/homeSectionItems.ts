import { LOWER_HOME_SECTIONS, type LowerHomeSection } from "./homeSections.ts";

/** A row by its key alone, so the list hears only of rows that come, go or move. */
export interface HomePageRow {
  readonly key: string;
  /** Rows of one type are built alike. */
  readonly type: string;
}

type RowSection = Exclude<LowerHomeSection, "threads">;

/**
 * What the sidebar lists around the threads. Rows only name their message or group chat, so the
 * list hears of a change only when one comes, goes or moves.
 */
export type SectionItem =
  | { readonly type: "section-title"; readonly key: string; readonly section: LowerHomeSection }
  | {
      readonly type: "section-row";
      readonly key: string;
      readonly section: RowSection;
      readonly row: HomePageRow;
    }
  | { readonly type: "section-no-threads"; readonly key: "no-threads" };

const TITLE = "title:";
export const sectionTitleKey = (section: LowerHomeSection) => `${TITLE}${section}`;
export const sectionRowKey = (section: RowSection, row: string) => `${section}:${row}`;

export const isSectionItem = (item: {
  readonly type: string;
  readonly key: string;
}): item is SectionItem => item.type.startsWith("section-");

/** The rows under each title. Null for a part with nothing to say yet, not even its name. */
export const lowerSectionRows = (input: {
  readonly notifications: {
    readonly rows: ReadonlyArray<HomePageRow>;
    readonly hasProjects: boolean;
    /** Null while nothing is snoozed or settled. */
    readonly putAway: object | null;
  };
  readonly groupChats: { readonly rows: ReadonlyArray<HomePageRow> };
}): Pick<Parameters<typeof withSections>[0], "notifications" | "groupChats"> => {
  const { rows, hasProjects, putAway } = input.notifications;
  return {
    notifications: hasProjects || rows.length > 0 || putAway !== null ? rows : null,
    // Agents open them, so without one there is nothing to say.
    groupChats: input.groupChats.rows.length > 0 ? input.groupChats.rows : null,
  };
};

/**
 * The titles in the order they have on every client, each with its rows unless it is folded away.
 * A section that is not `listed` has no title either.
 */
export function withSections<Thread>(input: {
  readonly notifications: ReadonlyArray<HomePageRow> | null;
  readonly threads: ReadonlyArray<Thread>;
  readonly groupChats: ReadonlyArray<HomePageRow> | null;
  readonly folded: ReadonlyArray<string>;
}): ReadonlyArray<Thread | SectionItem> {
  return LOWER_HOME_SECTIONS.flatMap((section): ReadonlyArray<Thread | SectionItem> => {
    if (input[section] === null) return [];
    const title: SectionItem = { type: "section-title", key: sectionTitleKey(section), section };
    if (input.folded.includes(section)) return [title];
    if (section === "threads") {
      return input.threads.length === 0
        ? [title, { type: "section-no-threads", key: "no-threads" }]
        : [title, ...input.threads];
    }
    return [
      title,
      ...(input[section] ?? []).map((row): SectionItem => ({
        type: "section-row",
        key: sectionRowKey(section, row.key),
        section,
        row,
      })),
    ];
  });
}
