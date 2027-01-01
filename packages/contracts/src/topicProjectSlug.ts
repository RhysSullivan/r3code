import * as Schema from "effect/Schema";

/** Lowercase letters, digits and dashes. Also the project's folder name. */
export const TopicProjectSlug = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,62}$/));
export type TopicProjectSlug = typeof TopicProjectSlug.Type;

/**
 * Work belongs to one project, which does it and says where it stands. It can also show in others
 * it touches. That gives those no say over it.
 */
export const alsoInProjects = {
  alsoIn: Schema.optionalKey(Schema.Array(TopicProjectSlug)),
};
