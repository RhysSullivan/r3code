# Remote environments

Verify environment identity before sending credentials. Routes and repository matches are hints.
Never downgrade HTTPS or fall back to loopback. Changing the route set revokes PR routing trust.
Reordering preserves it. Keep [identity repair state](../../apps/server/src/environment/ServerEnvironment.ts)
across competing initializers.

## Peer links

- [Peer calls](../../apps/server/src/peer/PeerLinks.ts) intersect `T3-Mode-Limit` with the target's grant.
  Namespace retry keys by caller because callers share one target session.
- Below Full access, preserve [linkOrigin](../../apps/server/src/mcp/linkOrigin.ts) through forks,
  children and spawns. Only same-origin threads may be changed. No project, settings, schedule
  or link changes. Skip setup and layout commands. Refuse launches requiring a layout.
  Even Full access needs [layout approval](04_environment-auth.md#non-standard-principals).
- Keep thread relay read-only. Only Full access can mint client pairing on the target.
  Enforce it there. Keep pairing human-triggered and check every delegated scope for new links.

## Route traps

- Hosted pairing keeps the secret in the fragment and strips it from history.
- Chromium ignores PAC for loopback. Remote previews need fixed SOCKS5, renderer-issued media
  tickets per connection and no direct fallback. Tunnel loopback only, never link-local.
  Both listeners must verify the local OS user on Linux and macOS. Windows lacks that check.
- [SSH cleanup](../../packages/ssh/src/tunnel.ts) stops only servers it launched.
  Negotiate capabilities across versions. See [updates](07_server-updates.md).
- **A worker's home is where the thread it works for is.** Group chats, message search, the
  Claude project and Notifications belong to the user, so a delegated thread and its subtasks use
  those of the environment they were delegated from ([`ActsAtHome`](../../apps/server/src/mcp/McpInvocationContext.ts)):
  one store, called over the link, never a second one to merge. When it cannot be reached the tool
  fails; a silent local group would hide what is said in it. A group member in a linked environment
  is woken over the link, and what could not be sent is kept in the group's record until it is.
- **Notifications are collected, not pushed.** A machine that only runs workers often has no link
  back, on purpose. So [`send_to_user`](../../apps/server/src/peer/LinkedMentions.ts) keeps a mention
  where the worker runs, and the environment that delegated the task
  [collects it](../../apps/server/src/peer/LinkedMentionCollector.ts) over the link it already has.
  It files only what its own records tie to a task that it started there, under a name made from the
  mention's id, so a lost answer or a restart neither loses nor doubles one. It then says what became
  of it, and only from that may the tool tell the agent that the user has it.
- **Files move by copy, when a text that names them arrives.** A path means nothing on another
  machine, so the reading side fetches each file that a report, post or message of a linked worker
  names and points the text at its copy ([`LinkedFiles`](../../apps/server/src/peer/LinkedFiles.ts)).
  It says in the text what it could not copy. The other way, only files of T3 Code's own attachments
  folder go along with a launch or a message, as attachments.
- **Taking over a thread adds no authority.** A captain can take over a user's thread in a linked
  environment. The thread's own environment keeps that as `delegatedFrom` with `takenOver`, so the
  user can undo it there while the captain's environment is away. Unlike a delegated task's parent,
  such a captain may not answer for the user, and the thread still settles, recovers and keeps its
  history as the user's own. The receiving side trusts the link that its caller is a captain, which
  grants nothing: the link's access decides.
- **`startedFor` only says where a thread is listed.** What an agent, a schedule or a script starts is
  listed under the chat it was started for, in any linked environment. The server records the chat at
  the top ([`startedFor.ts`](../../apps/server/src/orchestration-v2/startedFor.ts)) without asking
  another environment, so a run starts whether that one answers or not. Nothing else reads it: no
  wake, prompt or right. If the chat is gone or can't be asked, the thread is listed by itself.
