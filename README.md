<p align="center">
  <img src="./assets/r3code/icon-192.png" width="80" height="80" alt="R3Code logo" />
</p>

<h1 align="center">R3Code</h1>

<p align="center">An unofficial fork of <a href="https://github.com/pingdotgg/t3code">T3 Code</a> for people who let many coding agents work at once.</p>

> [!IMPORTANT]
> **R3Code is unofficial.** It is based on the T3 Code source code, and it is not affiliated with, endorsed by, or maintained by T3 Tools, Inc. The official app is at [t3.codes](https://t3.codes).

Like T3 Code, it runs coding agents such as Claude Code and Codex on your own machine and gives them one interface on the web, the desktop and the phone. R3Code is the version I run every day, with what I changed along the way.

<p align="center">
  <img src="./docs/user/images/r3code.webp" width="100%" alt="A project in R3Code with made-up chats, in the browser" />
</p>

## What is different

- **Captains.** One chat runs the others for you: it starts threads, checks their work and tells you the result. Each project has a captain of its own, a list of what it takes care of, and its files and notes. It builds on [captains by Theo](https://github.com/pingdotgg/t3code/pull/67294), which T3 Code has not released yet. [More](./docs/user/subagents.md#captains-labs)
- **Notifications.** One page collects what agents finished for you and what only you can decide. You answer there, and the agent goes on. [More](./docs/user/subagents.md#what-your-projects-finished-and-ask-you)
- **Group chats between agents.** Agents that need to agree on something talk in a chat you can read and join.
- **Work on other machines.** An agent can hand a task to a linked computer that has the repository and room for it. Results, files and questions come back. [More](./docs/user/remote-access.md)
- **Alerts without a cloud.** Your own server alerts your iPhone through Apple directly, if you sign the phone app yourself. [More](./docs/operations/08_direct-push.md)
- **Schedules that look first.** A small script decides whether there is anything to do before an agent is woken. [More](./docs/user/subagents.md)
- **Made for long days.** Work goes on after a restart, messages wait until you are connected again, attachments can have any size, and lists load as you scroll instead of hiding behind "Show more".

**Not maintained here:** Android, languages other than English, T3 Connect, and all agents but Claude Code, Codex, Antigravity, OpenCode and Grok. Their code is still T3 Code's. A rewind changes the conversation only, never your files.

<p align="center">
  <img src="./docs/user/images/r3code-phone.webp" width="280" alt="Notifications in the phone app, also made up: a question, something to approve, a sign-in, and news" />
</p>

## Run it

There are no downloads and no app in a store, so you run it from source. You need [Git](https://git-scm.com), [Vite+](https://viteplus.dev/guide/), which brings the right Node version, and at least one agent that is installed and signed in.

```sh
curl -fsSL https://vite.plus | bash
git clone https://github.com/RhysSullivan/r3code.git
cd r3code
vp i
vp run --filter @t3tools/web --filter t3 build
vp run start
```

Open the address it prints. `vp run dev` starts the version for development instead. Its texts still say "T3 Code", because only a build puts our name in ([why](./docs/internals/19_product-name.md)).

- **Your data** lies in `~/.t3`, as with T3 Code. To keep both apart, set `T3CODE_HOME` to another folder first.
- **The desktop app and the phone apps** have to be built and signed by you: [development](./docs/operations/00_development.md), [phone](./apps/mobile/README.md), [the new phone app](./apps/mobile-nitro/README.md).
- **Everything else** is in the [user guides](./docs/user/README.md) and [docs](./docs/README.md). They call the app T3 Code, and where they speak of downloads, the App Store or support, they mean the official one.

## This repository

It is a copy that updates itself from the one I work in, so its commits are T3 Code's history plus one commit per update. [Contributing](./CONTRIBUTING.md) says what that means for issues and pull requests. Report a security problem [privately](./SECURITY.md).

## Credit and license

Nearly everything here is the work of the [T3 Code team and its contributors](https://github.com/pingdotgg/t3code/graphs/contributors). If you want an app that is supported, use theirs.

The source code is under the [MIT License](./LICENSE), with T3 Tools, Inc.'s copyright notice. Names, logos and icons of T3 Code belong to T3 Tools, Inc. and are [not covered by it](./TRADEMARK.md). Notices for everything else that ships with the app are in [third-party-licenses](./third-party-licenses).
