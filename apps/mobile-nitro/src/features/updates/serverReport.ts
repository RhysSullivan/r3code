import { UPDATE_SERVER } from "./updateServer.ts";

/**
 * Tells the server of the updates about this start: it is there before any machine is connected, and it logs every
 * address. Nothing may depend on it, and it gets no names of chats or machines.
 */
export async function tellServer(facts: Readonly<Record<string, unknown>>): Promise<void> {
  if (UPDATE_SERVER === "") return;
  const query = Object.entries(facts)
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => `${name}=${encodeURIComponent(String(value))}`)
    .join("&");
  await fetch(`${UPDATE_SERVER}/start-report?${query}`).catch(() => undefined);
}
