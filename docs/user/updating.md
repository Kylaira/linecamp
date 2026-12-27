# Updating LineCamp

LineCamp never updates itself. You choose when. The [desktop app](./desktop.md#update-it) tells you about a new version and waits for you to install it.

## Update the server

Run the install command again on the computer that runs LineCamp:

```sh
curl -fsSL https://raw.githubusercontent.com/kylaira/linecamp/main/scripts/install.sh | sh
```

It installs the newest release, backs up the database and restarts the service. If the new version does not start, the old one comes back. Refresh open browser tabs afterwards. The [changelog](../../CHANGELOG.md) says what changed.

The restart pauses running agents for a moment, so update between tasks if you can.

To install a certain version, add it at the end: `sh -s -- 0.2.0`. Going back to an older version is not supported, because an older version may not understand the newer database.

## Back up and move

Everything except your project folders is in `~/.linecamp`. Stop the server while you copy it:

```sh
systemctl --user stop linecamp
tar -czf ~/linecamp-backup.tgz -C ~/.linecamp --exclude=./runtime .
systemctl --user start linecamp
```

`runtime` is the program itself, which the installer downloads again. Keep the backup private: it holds your chats, and the sign-ins of your paired devices.

To restore it, or to move to another computer, unpack it before you install:

```sh
mkdir -p ~/.linecamp
tar -xzf ~/linecamp-backup.tgz -C ~/.linecamp
curl -fsSL https://raw.githubusercontent.com/kylaira/linecamp/main/scripts/install.sh | sh
```

Copy your project folders to the same paths too, and sign in to your agents again on the new computer.

## Continue threads after restarts

**Settings → Maintenance → Continue threads after restarts** is on by default. After an update, crash or reboot, active threads pick up where they were. Threads waiting for subagents or monitors wake up and learn that the background work stopped.

- Threads that wait for your approval or answer stay as they are. So do archived, snoozed and settled threads.
- After three crashes in a row during the same turn, the thread waits for your next message.

## Update your agents

Your agents, such as Claude Code and Codex, update separately. Open **Settings → Providers** and choose **Update now** or **Update all**. Running chats keep the version they started with.

Turn on **Automatically update provider CLIs** in **Settings → Providers → Advanced** to install agent updates when nothing is running. A new release is installed once it has been out for a day.

## If an update fails

- Run `linecamp service status`. It shows the running version and where the log is.
- Make sure you ran the installer as the same user who installed it, on the computer that runs the server.
- Still stuck? [Open an issue](https://github.com/kylaira/linecamp/issues) and include the last lines of the log. Remove anything private first.

### Update refused: old service launcher

The background service is still running the launcher of an older version, which cannot undo a failed update safely. Nothing was changed. On the computer that runs LineCamp, run the install command again, or `linecamp service restart` if the message gives that command, then update again.
