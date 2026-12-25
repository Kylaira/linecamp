# The background service

The [install script](./install.md) sets LineCamp up as a service on your Linux computer. It starts with the computer and keeps running when you close the browser or sign out.

## Manage the service

| Task                           | Command                                 |
| ------------------------------ | --------------------------------------- |
| Check it and find the log      | `linecamp service status`               |
| Restart it                     | `linecamp service restart`              |
| See how other devices reach it | `linecamp status`                       |
| Connect a device               | `linecamp pair`                         |
| Update or remove it            | [Run the install script](./updating.md) |

Pairing codes are never written to the log.

## Change the service settings

Put `KEY=VALUE` lines in `~/.linecamp/service.env`, then run `linecamp service restart`. Values are taken as written, with no shell expansion. Put quotes around values with spaces or `#`. Updates keep this file.

```dotenv
LINECAMP_PORT=13773
LINECAMP_LAN=true
```

| Setting         | What it does                                                                      |
| --------------- | --------------------------------------------------------------------------------- |
| `LINECAMP_PORT` | The port. The default is 13773, or the next free one                              |
| `LINECAMP_LAN`  | `true` lets other devices on your network and tailnet connect after you pair them |
| `LINECAMP_HOST` | Listens on one address only. It overrides `LINECAMP_LAN`                          |

- You can't change `PATH`, `LINECAMP_HOME`, `LINECAMP_BOOT_SERVICE_UNIT` or `LINECAMP_SERVICE_LAUNCHER_CONTEXT` here.
- Run `chmod 600 ~/.linecamp/service.env` if the file holds secrets.

## Keep the server responsive under memory pressure

Agents run at a lower priority than the server, but heavy memory use can still make Linux stop it. Run this as your normal user:

```sh
linecamp service protect
```

It shows the system changes, asks you to confirm, and asks for `sudo`. It can protect Tailscale and SSH too. Run `linecamp service restart` afterwards. `linecamp service protect --undo` removes the protection.

When the host is in trouble, the sidebar says so: **Low on memory** (this can happen before
memory runs out), **Almost out of disk space** (where LineCamp keeps its data and
worktrees), **Machine overloaded** (work waiting for a CPU), or **Disk I/O waits**
(some tasks are waiting for disk reads or writes).
A machine that is merely busy shows nothing. With several machines in trouble,
one notice covers them all. On Linux the warning names the agents using the most
memory or CPU, and you can force stop one there to free the machine for the
rest. Their threads also show a warning icon in the thread list.

You can hide the notice until the problem clears, for an hour, or until tomorrow. Hiding
lasts only on that device, and a different problem always shows. A notice hidden
until the problem clears also shows again if the problem comes back later, or if
no device was connected to that machine for a while. The thread warning icons
stay.

## Troubleshooting

Run `linecamp service status` to see the log path and any problems:

| Status                                 | Fix                                                                                                                     |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `linger-disabled`                      | Run `sudo loginctl enable-linger "$(id -un)"`, then try again as your normal user. Never run LineCamp as root.          |
| `linger-unavailable`                   | Check `loginctl show-user "$(id -un)" --property=Linger` and that `systemd-logind` runs.                                |
| `user-manager-unavailable`             | Run `systemctl --user status` in a login session to check that systemd works for your user.                             |
| `service-disabled` / `service-stopped` | Read the log and `systemctl --user status linecamp.service`, then run `systemctl --user enable --now linecamp.service`. |
| `restart-pending`                      | Run `linecamp service restart` to switch to the new version.                                                            |

## Database space

LineCamp removes old internal history by itself and keeps your conversations. Very long tool input and output is shortened when it is saved, keeping the start and the end.

Most of a large database is the record of what agents did, not what was said. To delete the old part of that record, turn on **Settings → Labs → Delete old tool calls**. It is off by default, and **what it deletes does not come back**. Once the database is over 1 GiB, LineCamp deletes commands and their output, file edits, searches, other tool calls and reasoning:

- **Subagents:** after 2 days without activity. The parent thread keeps the prompt and the answer.
- **Other threads:** after 30 days without activity.
- **Compacted threads:** 2 days after a compaction, long tool input and output from before it is cut. Commands keep the last 2,000 characters of their output.

Messages, answers, plans, failed steps, checkpoints and side chats stay, and so do room messages. Files in your projects are not touched: what goes is the record of the edit, so you can no longer see in the thread what an agent changed. Turning the setting off stops the deletion. The agent's own session files, such as the ones Claude Code keeps, are separate and are not changed. For a [connected agent](rooms.md), the steps it reported are LineCamp's only copy.

LineCamp gives freed space back to the disk while you keep working. With 1 GiB or more to return, that can take a few hours. To get it back at once, use **Reclaim** in **Settings → Maintenance**. LineCamp goes offline for a few minutes, running agents stop, and it needs free disk space of about twice the size of your data.
