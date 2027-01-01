import type { EnvironmentPresentation } from "@t3tools/client-runtime/connection";
import { resolveLinkedThreadOpen } from "@t3tools/client-runtime/linked-thread";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

/** Whether a tapped thread opens read-only through `viaEnvironmentId`'s link to it. */
export function threadLinkOpensReadOnly(input: {
  readonly environmentId: EnvironmentId;
  readonly viaEnvironmentId: EnvironmentId;
  /** Null while `viaEnvironmentId` has not said what it links to, undefined without a link. */
  readonly linkedName: string | null | undefined;
  /** This app's own saved connection to `environmentId`, null without one. */
  readonly own: Pick<EnvironmentPresentation, "connection"> | null;
}): boolean {
  if (input.linkedName === undefined) return false;
  // Before the links are known, the read-only view says why a thread cannot be read.
  if (input.linkedName === null && input.own !== null) return false;
  return (
    resolveLinkedThreadOpen({
      environmentId: input.environmentId,
      viaEnvironmentId: input.viaEnvironmentId,
      own: input.own ? { connected: input.own.connection.phase === "connected" } : undefined,
      linked: true,
    }) === "linked"
  );
}
