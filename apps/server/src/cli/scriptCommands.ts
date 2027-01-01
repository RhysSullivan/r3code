/** Set by the server for one run of a scheduled script. Kept apart from its service: this loads first. */
export const SCRIPT_TOKEN_ENV = "T3CODE_SCRIPT_TOKEN";

const ALLOWED = new Set(["ask", "thread", "help", "--help", "-h", "--version", "-v"]);

/**
 * Every other command acts as the owner of the machine: it pairs devices, links machines, changes
 * settings. A scheduled script runs with the rights of the thread that wrote it instead.
 * `usage limits` only reads how full the plans are. It takes no flags here, so it can't pick another server.
 */
export const scriptCommandRefusal = (
  args: ReadonlyArray<string>,
  env: Readonly<Record<string, string | undefined>>,
): string | undefined =>
  (env[SCRIPT_TOKEN_ENV] ?? "") === "" ||
  (args[0] !== undefined && ALLOWED.has(args[0])) ||
  (args.length === 2 && args[0] === "usage" && args[1] === "limits")
    ? undefined
    : `A scheduled script cannot run \`t3${args[0] === undefined ? "" : ` ${args[0]}`}\`. It can use \`t3 ask\`, \`t3 thread\` and \`t3 usage limits\`.`;
