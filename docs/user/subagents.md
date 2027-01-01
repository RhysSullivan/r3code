# Subagents and delegation

For parallel edits, ask the agent to delegate each task in a separate Git worktree. **Uncommitted edits stay behind.** Without isolation, agents can edit the same files.

- **Same project**. The worktree starts at the parent thread's commit. Commit any required edits first.
- **Another project on the same machine**. The task runs in that project's folder, or in a worktree from its default branch. Moving the parent to another project leaves the task where it is. Deleting the parent or removing its project also deletes the task.
- **[Linked machine](./remote-access.md#link-another-environment)**. The worktree uses the target project's remote default branch when available. If it needs changes from your feature branch, give the agent a patch or a commit it can fetch.

Use `@` to suggest another model. A delegated agent can't exceed the parent's [permissions](./permission-modes.md).

Expand the work duration or tap the mobile agent count. Open a delegated thread to send instructions or approve work. Provider-native agents are read-only here. Message their parent instead.

Stopping the parent also stops delegated work. Finish or cancel it before archiving. Work on a linked machine goes on when you archive or delete its parent: the report then goes to the next chat above that is still there, else to the project's captain. With neither, the agent that did the work tells you itself. Ask the parent to [watch PRs](./source-control.md#linked-pull-requests-and-watching).

## Captains (Labs)

A captain is a thread that runs other threads for you. You talk to the captain, and it starts, checks and corrects the rest. It leaves the work itself to them: even a small request, such as looking something up or changing one line, goes to a thread. Its chat holds only what you write, what it decides to tell you and what other agents and it write to each other. When work you asked for is finished, it gives you the result, or says what still has to happen first.

1. Turn on **Settings → Labs → Captain mode**.
2. Open a new thread and type `/captain`, alone or followed by what you want done. To turn an existing thread into a captain, type `/captain` there between turns, or right-click it (long-press on a phone) and choose **Make captain**. It keeps its history and waits for your next message.
3. Ask for something. Write again whenever you like: a captain reads your message even while it works.

Under each message, the captain's chat lists the threads the captain opened for it, in the order they started. They appear once the message is there, also when their threads started earlier. A row shows how its thread is doing: moving dots while it works, a check when it is done, or that it failed or was stopped. Click one to open the thread beside the chat, or tap it on a phone and go back when you are done. Threads the captain only writes to or hears from get no new row. Find every thread in the thread details (**Threads** on a phone).

A message from another agent, such as another project's captain, looks the way it does in any other thread: one folded line with the sender's name. Click it to read it all, or the name to open that chat.

When a turn is over, a **Worked for** line above the captain's message holds what it thought and did, including what it wrote to chats it does not run. Click it to look inside. Secrets and approvals never show there. If another agent's message needed nothing from you, the turn ends in a line or two on what changed instead of a message. That line sends no notification and does not mark the chat unread. A turn that only took in a thread's report, and had nothing to tell you, does not show.

Ask for a chart and the captain has a thread make it, then shows it in its own chat.

In the sidebar, a captain's card can have one line in its own words about where the work stands, such as "Fixing the login timeout". It shows while the captain or its threads work, while its chat asks you something, and after new results until you open the chat. The rest of the time there is only the title, also while a schedule or a script is waiting for something. Below it are how many of its threads are working and how long they have been at it. On a phone, the line is under the captain's title in the thread list. Stopping the captain clears it.

A captain decides what it can and tells you what it chose. When it does need a decision from you, it asks in its message; write back as you would to anyone.

When a thread has a question, the captain that started it answers it, or finds out. Only what you alone can decide comes to you, as a [notification](#what-your-projects-finished-and-ask-you) that opens the thread. So does a question the captain has not got to within an hour. Approvals, secrets and sign-ins always come to you, at once. The thread goes on with what you gave it, and the captain hears how you settled it with the next message it gets.

Its threads show only in the captain's thread details (**Threads** on a phone), with the ones at work first and the model each one runs on. When they all run on the same model, it is named once at the top. Open one to read along, or click its pull request to review it. To change what a thread does, tell the captain, or write to the thread yourself: its message box works like any other. The captain hears what you wrote there with the next message it gets. To get from an open thread to its captain, click the captain's name at the top, or choose **Ask the captain** in the thread's menu on a phone.

To hand a captain a thread you already have, drag the thread onto the captain in the sidebar, or right-click it (long-press on a phone) and choose **Move to captain**. It keeps its history and goes on with its work. The captain reads where it stands, tells you, and carries on with it or asks what you want. To take a thread back, right-click it in the captain's thread details (long-press under **Threads** on a phone) and choose **Remove from captain**. It is in the open thread's own menu too. You can take back threads the captain started, too. To move a thread from one captain to another, ask the captain that should have it to take it over: running work goes on, results and questions go to the new captain, and the old one is told once.

A captain can also take over a thread on another machine that is [linked](./remote-access.md) to its own with full access. Ask it to, or do it by hand the same way: **Move to captain**, or **Add to Project…** for a project's captain. The thread keeps running there with its history and schedules, shows only under the captain, and opens and goes back like the others. The captain hears its answers to what it asks, but not each run of its own schedules, and what the thread asks you stays for you to answer. You can take it back also while the captain's machine is away.

- The eye button in the thread details shows all of a captain's work, also while it runs.
- The stop button stops the captain and every thread it runs.
- **Stop being captain** turns it back into a normal thread and shows everything it did.
- When you archive or delete a captain, or it stops being one, the threads you moved to it come back to your sidebar.

### What a project takes care of

A project's main chat is a captain that also keeps a list of what you count on the project for. It is in the chat's thread details, where other captains list their threads; on a phone, tap **Responsibilities**, the check mark at the top of the chat. It says what is in progress, what comes next, what recurs, and what is finished. It does not say what waits for you: whatever a project needs from you is in [Notifications](#what-your-projects-finished-and-ask-you), and only there.

Just ask in the chat. Each separate thing you ask for gets its own line, also when one message holds several or the captain is busy. A message the captain missed, or did not get to because you stopped it, shows on top instead of getting lost.

Click a line to go straight to where you can deal with it. Work in progress opens its thread, and finished work the message that reported the result. The text under the title says where the click leads. If that place is gone, T3 Code opens the next best one and says so. If there is nothing to open, the click starts a message about it to the captain. Where a message is about more than one thing, it opens at the part about this one.

On an unfolded phone or a tablet the list stays open beside the chat, so you can go from one line to the next; the one you opened is marked. It stays open or closed as you left it, also for the next project chat you open. On a folded phone, go back and the list is where you left it.

Right-click a line, or hold it on a phone, for its other threads, what you wrote, and to mark it done, rename, reorder or drop it. The captain hears about it. Something counts as done once you can use the result, not when a thread finishes. Before the captain closes a line, T3 Code compares what you wrote for it with what you got. Where a part seems to be missing, the captain has to look at your words first. T3 Code also looks every few minutes for lines that say they are under way while nothing works on them, and tells the captain once.

Not now? Tell the captain when you want to hear about it again, such as "remind me at 11:30". The line then waits quietly under **Coming up** with that time, and comes back by itself.

A thread that works on nothing in the list shows below the open lines, and search finds every thread in the project. A project without a list yet shows its threads instead. To list what you asked for before, tell the captain to fill its list from the chat so far.

### What your projects finished and ask you

**Notifications**, [below your projects in the sidebar](./thread-sidebar.md#projects-notifications-and-threads), is one feed for all projects, newest first. It includes messages agents send you about finished work, problems and questions, plus group chat mentions of `@user`. Workflow questions, paused runs, blocked actions and steps you need to take outside T3 Code also appear here. Each row says what happened or what you need to do, with the source and time below. Newer word on the same thing takes its place. A small picture shows what a message has to show. What waits for you stands on top, marked **Reply**, **Approve**, **Sign in** or **To do**.

Any other chat can be in it too, under its own name: when its agent cannot go on without you, when it has something you can use now or merged a change, when something went wrong for you, and when a question, an approval or a sign-in of T3 Code itself waits there. Threads that work for a project's captain write to you there only when you must do something in that thread, such as signing in, under the project's name. That row opens the thread, and your reply goes to it. What they finished comes from the captain, so its row opens the project's chat. What comes in while you look at the chat gets no row, unless you leave without answering.

What you write to an agent comes back as a reply, also when its result takes longer. Only what it says to you counts as one: not its reports to other agents, and not what it writes in turns that an agent, a schedule or finished work began. In a thread that works for a captain, a plain yes or a code gets no reply, and whatever you asked there without an answer goes to the captain, which brings it to you.

An agent that waits for you stops and costs nothing until then. Your reply starts it again. So does settling its row, which tells it that you are done with it or do not need it, a few seconds later, so that you can still undo. Settling or snoozing never answers an approval or a question: those have their own buttons in the chat.

Click a message to open it in its project's chat, with your reply attached. The feed stays where it is, so you can go on with the next one. On a folded phone, go back and it is where you left it.

What you write to a message is kept with that message. Open another one, also in the same chat, and the box changes to your reply to that one. Open the chat itself, or take the reply line away, and you see what you were writing in the chat.

In a group chat, each thing an agent tells or asks you has a row of its own, as in any other chat: a result never hides behind a question that is still open. Your reply settles only what it answers, whether you quote it or not. If you name nobody, it goes to the agents that stopped to wait for you. Settling a row leaves the group open for the agents.

Bold with a blue dot is what you have not read. A message counts as read once you open it here, or were in its chat after it came, on any device. **Mark all as read** clears the rest.
**Snooze** and **Settle** work as they do for threads: with the buttons on a row, its right-click menu, a swipe or a long press on a phone, `mod+shift+s` for the message you have open, and the command palette. The chat a message is in is never snoozed or settled with it.

- **Snooze** hides a message until the time you pick. It then comes back on top, unread, and its row says until when it was snoozed. Newer word on the same work waits too, and shows when it returns. It comes back early only if something went wrong or a captain asks you something new.
- **Settle** clears a message from the feed. **Reply** to one and it settles by itself. A message without news settles after a week. What you settled or answered stays away, on every device: newer word on it only changes its text, and you read it in the chat. It comes back when there is something new for you to do or decide, or when something that worked has broken, and its title then says what is new. A problem keeps its one row until it is fixed, and that row then says so.
- Settle or snooze the message you have open, and the one below it opens, or the one above it at the end. Press `mod+shift+s` again and again to go through the list. Undo brings a message back and opens it again. A reply leaves you where you are, to see the answer. On a phone with the list on a screen of its own, you stay in the list.
- A question has one row. When an agent asks it again, the row says it in the newest words and opens the newest message. Answer it in the chat, with or without a quote, and the row goes. If you write about something else, or it is not clear, it stays. The same question elsewhere, as in a group chat or another project, goes and comes back with it. A problem stays until it is fixed, but stops looking like a question once you answered.
- The clock beside the heading shows what you **snoozed** and **settled** in place of the feed, and brings it back. Click it again for the feed. **Go to snoozed and settled notifications** in the command palette leads there too. Without a clock nothing is put away.
- With nothing new, only the heading is left.

### Put projects under projects

Drag a project onto another in the sidebar, or hold it on a phone, and it shows under that one. Its main chat, threads, instructions and memory stay its own: this only changes where you look. The list of the project above then covers everything under it, with each line naming its project. Open a project further down to see only its own part, and use the project name in the chat's header to go back up. Click the arrow beside a project to fold away the ones under it.

Right-click a project, or hold it on a phone and let go, for the rest:

- **Also show in** keeps it where it is and shows it under another project as well. It is the same project in both places, and appears once in any list above them.
- **Take out of** removes it from the project it is under.
- **Show every project here** puts all your projects under this one, including those you make later. Take one out to leave it at the top.

The captain of a project above sees what is open below and can pass work on to those captains. They keep running their own projects, and only you answer their questions. A captain can also show one line of its list in another project that it touches; the line then names the project it belongs to.

When a machine is offline, its projects stay in the list as they were last seen, and the list says so.
