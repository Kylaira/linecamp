# FAQ

## Where does LineCamp come from?

It is an unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code), an open-source project by T3 Tools, Inc. We added rooms, named agents, checked tasks and device roles, and we run nothing in the cloud. T3 Tools, Inc. does not make, endorse or support LineCamp. You can run both on one computer: they share no folders, commands, services or ports.

## Does it come with an AI model?

No. It drives agents you already have, such as Claude Code, Codex, Grok Build, OpenCode, Google Antigravity, Kiro, Pi, Muse Code, fx, or any [ACP agent](./providers-acp.md). See [Providers](./install.md#providers).

## What does it cost?

LineCamp is free. You pay your own agent provider.

## Can I use it at work or for clients?

Yes. You can use it inside a business and on paid client work, and what you build with it is yours to sell. You can't resell LineCamp, release it under another name, or offer it as a competing service. See the [license](../../LICENSE).

## Can I use my Claude or ChatGPT subscription?

Yes. LineCamp runs the provider's own program, signed in with your account. Your provider's terms still apply.

## Can I use an API key or OpenRouter?

Yes. Add another provider in **Settings → Providers** with its own key and address. See [OpenRouter for Claude](./providers-claude.md#openrouter-and-local-routers).

## Does my code go to your servers?

No. We don't have any. See [What leaves your computer](./telemetry.md).

## Can I use it on my phone?

Yes, in the phone's browser. There is no app to install, but you can [add it to your home screen](./remote-access.md#give-it-its-own-window-or-icon). See [Remote access](./remote-access.md) to connect.

## Does it run on Mac or Windows?

The server runs on Linux only for now. You can open it from a browser on any computer, and [give it its own window](./remote-access.md#give-it-its-own-window-or-icon). A Mac app is on the way.

## Can I add several accounts for one provider?

You can add a separate work and personal account ([Codex](./providers-codex.md#use-multiple-accounts), [Claude](./providers-claude.md#multiple-accounts-and-presets)). LineCamp does not switch between accounts to get around limits.

## Why is my provider not showing up?

Usually its program is not installed, not signed in, or not on the `PATH` of the computer that runs the server. Sign in there first, for example with `codex login` or `claude auth login`. If it still doesn't show, set **Binary path** in **Settings → Providers**.

## Old worktrees fill my disk. How do I clean them up?

Turn on automatic cleanup in **Settings → Worktrees → Cleanup**, or choose **Delete now** in **Settings → Maintenance → Cleanup**. See [Storage cleanup](./project-settings.md#storage-cleanup).

## Can I make my own version?

You can change it and use your version yourself or at work. You can publish it too, as long as it doesn't compete with LineCamp, paid or free. The [license](../../LICENSE) has the full terms. Give your version its own name and logo. See [Trademarks](../../TRADEMARK.md).
