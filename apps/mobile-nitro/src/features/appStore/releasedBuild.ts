/**
 * The build on our install page that the app tells its user about, in place of the App Store. Change it only when a
 * build is released. An `optional` build stands in Settings > About alone; the home screen says nothing about it.
 */
export const releasedBuild: { readonly number: number; readonly optional: boolean } = {
  number: 10,
  optional: true,
};
