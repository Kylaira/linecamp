# Remote access

Your agents work on the computer that runs the LineCamp server. You can watch and steer them from a browser on any other device, including your phone. The server must stay on and awake.

A new install answers only on its own computer. Pick one of the ways below to open it up.

## With Tailscale (recommended)

[Tailscale](https://tailscale.com) connects your own devices privately, at home or away. It is free for personal use.

1. Install Tailscale on the server and on your other device, and sign in to the same account.
2. Turn on [MagicDNS and HTTPS certificates](https://tailscale.com/docs/how-to/set-up-https-certificates) for your tailnet.
3. On the server, let your user manage Tailscale once: `sudo tailscale set --operator="$USER"`.
4. Run `linecamp pair --tailscale` and open the link, or scan the code, on the other device.

Some features, such as voice input, live device video and [alerts on your phone](./alerts.md), need HTTPS. This way gives you that.

To stop sharing it, run `tailscale serve --https=443 --set-path=/ off`. If port 443 is taken, add `--tailscale-serve-port 8443` to the pair command.

## With SSH

If you can already sign in to the server with SSH, this needs no other setup. On your laptop, run:

```sh
ssh -L 13773:127.0.0.1:13773 you@your-server
```

In that session, run `linecamp pair` and open the link on your laptop. The page works while the SSH session is open. If your server uses another port, `linecamp status` shows it. Use that number in both places.

## On your home or office network

Run the install command with `--lan`. This also works on a server that is already set up:

```sh
curl -fsSL https://raw.githubusercontent.com/kylaira/linecamp/main/scripts/install.sh | sh -s -- --lan
```

Then run `linecamp pair` and open the link on the other device.

Anyone on that network can reach the page, but only a paired device can use it. The connection is plain HTTP, so use this only on a network you trust. Alerts are not available over plain HTTP. Do not open the port to the internet. To turn it off, set `LINECAMP_LAN=false` in `~/.linecamp/service.env` and run `linecamp service restart`.

## Come back to it

The pairing link is only for the first visit. After that, open the same address without the `/pair` part, and bookmark it:

| How you opened it      | Address to bookmark                                                          |
| ---------------------- | ---------------------------------------------------------------------------- |
| On the server, or SSH  | `http://127.0.0.1:13773`. With SSH, start the same `ssh -L` command first    |
| Home or office network | `http://` and the address in your pairing link, such as `192.168.1.20:13773` |
| Tailscale              | `https://` and the server's Tailscale name                                   |

### Give it its own window or icon

Your browser can open LineCamp in its own window, with an icon like any other app:

- **Mac, Safari:** open LineCamp, then choose **File → Add to Dock**.
- **Mac, Windows or Linux, Chrome:** open the browser menu, then **Cast, save, and share → Install page as app**.
- **iPhone or iPad, Safari:** choose **Share → Add to Home Screen**.
- **Android, Chrome:** open the browser menu, then **Add to Home screen**.

The new icon may ask you to pair again, because it can keep its own sign-in. Run `linecamp pair` on the server and paste the **Token** it prints.

## Paired devices

- A pairing link works once and expires after five minutes. Treat it like a password.
- A paired device stays signed in while you use it. After 30 days without use it has to pair again.
- See and remove devices in **Settings → Sharing & access**, or with `linecamp auth session list` and `linecamp auth session revoke <id>`.
- The first device you pair with a new server becomes its Owner. A browser keeps its role when it pairs again. If your only device is signed out, pair it again with `linecamp pair` on the server and it is the Owner again, as long as no other device is signed in. A server that already had paired devices and no owner stays as it is: every device can do everything you can, including run commands, until you set up an owner in **Settings → Agents and rooms → Device access**.
- When an owner makes a link in **Settings → Sharing & access → Create link**, they pick what the new device can do: Controller, Viewer or Owner. The device can start as soon as it is paired. If the owner who made the link is removed or stops being an owner before it is used, the device gets no role.
- On the server, `linecamp pair --role controller` does the same once the server has an owner. `--role owner` is also the way back in when other devices are signed in and none of them is an owner. On a server that had no owner, it leaves your other devices able to only read until you give them a role.
- A device paired without a role is a Viewer, which can only read. This includes devices you paired before there was an owner. In **Settings → Agents and rooms → Device access**, an owner can make a device a Controller, which can run commands but can't change access or settings, or an Owner. **Revoke access** stops a device from opening the workspace at all. Each device shows its system, whether it is a browser or the LineCamp app, and when it last connected, so you can tell two devices with the same name apart.
- If **Private coordinator** is on, a device without a role can't open the workspace at all. It shows "This device is waiting for access" until an owner gives it a role. Pick the role when you make the link and it never waits.
- To limit a device before you pair it, pass `--scope <scope>` one or more times to `linecamp pair`. `linecamp pair --help` lists the scopes.

### Name your servers

A server uses its computer's name. To change it, choose **Rename…** from its menu in **Settings → Environments**, or run `linecamp environment name "Big Box"`.

### Balance new threads across machines

With two or more connected machines, enable **Settings → Environments → Load balancing** (per client) to auto-select a host for new threads in shared projects. Set each machine to **Prefer**, **Normal**, **Less often**, or **Manual only**.

## Browser on a remote environment

Browser tabs belong to the host environment so you and your agents share them from any device.

- **Streaming & local loading**: The web app streams tabs from the host.
- **Take control**: Click **Take control** before typing into an agent's tab, and release control when done.
- **Local servers**: LineCamp lists listening ports from your terminals and agents as `http://localhost:<port>` (set a script's **Preview URL** for HTTPS or subpaths). Disable discovery with `LINECAMP_PORT_DISCOVERY=0`.

### Browser host setup

The first server browser tab downloads ~120 MB headless Chromium (shared with [HTML renders](./html-renders.md)). On Ubuntu 23.10+ or minimal Linux containers, run the one-time setup command on the host:

```sh
sudo ~/.local/bin/linecamp browser setup
```

This installs an AppArmor profile for Chrome's sandbox plus missing libraries and fonts. Never run the server as root (Chrome's sandbox rejects root); if sandboxing is impossible on your host, set `LINECAMP_SERVER_BROWSER_SANDBOX=0` in the server environment and restart.

## Link another environment

Link two LineCamp machines so agents on one can launch, message, delegate to, and manage threads on the other.

1. On the source machine, open **Settings → Environments → Linked environments → Link** (or drag from one machine's `+` to another on the Environments map, or run `linecamp environment link <address> --pairing-code <code> --access <mode>`). Use **Link several…** or `--from <file>` for batch linking. Update both machines first: older versions refuse links unless **Settings → Labs → Linked environments** is on (or `"linkedEnvironmentsEnabled": true` in `userdata/settings.json`).
2. Links are one-way (tick **Also link … back** for two-way) and do not chain. Links expire after 30 days of inactivity and can be revoked in **Settings → Sharing & access** or **Forget**.

- **Access boundary**: Agents never get more permissions on the target than the link's access level or their own thread mode. Below Full access, linked agents can only modify threads they started and skip project setup scripts.
- **Delegation**: Agents can target a linked machine with `delegate_task`, or ask you to link an unlinked machine via an in-thread approval card.
- **Plain HTTP on a LAN**: A link can use a machine's plain `http://` IP address in a private range (`10.x`, `172.16–31.x`, `192.168.x`) when it is the only kind of address offered. If you also offer an HTTPS, Tailscale, or LineCamp Connect address, as picking a machine from the list does when it has one, the link uses only that and never falls back to plain HTTP. Forget an existing encrypted link before switching to plain HTTP. Plain HTTP to any other address or hostname is refused, except loopback and Tailscale addresses. If the server sends its requests through a proxy, add the exact LAN address to `NO_PROXY` (ranges like `192.168.0.0/16` don't work). Otherwise the link's credentials pass through the proxy unencrypted.

### Read a linked machine's threads

Open a delegated task or thread link on a linked machine to follow it live (read-only) in the right panel without pairing your client directly. Click **Connect to interact** to pair and take action (one-click if the link has Full access and you can manage access). Files, images, and HTML renders stay on the remote machine until you connect directly.

### Continue a thread on another machine

A thread can move to a linked machine with its conversation and its code: commits you have not pushed, uncommitted edits and new files. Choose **Continue on another machine** from the thread's menu or the command palette, then pick the machine. The thread has to be idle.

You can also tell the agent to move it, for example "I need to wrap up, move this to my VPS". The agent can only ask: a card in the thread lets you pick the machine and confirm, or decline. Once you accept, the agent finishes its reply, then the thread moves and picks up where it said it would. Sending a message before then cancels the move.

If you choose a machine this app is connected to and it still needs a link, you can set up that link from the move card. If the project is missing, choose **Add project and move** to clone it on the destination as part of the move.

A **No project** thread continues in its own new folder under **No project** on the other machine. Update LineCamp on both machines first. The folder can contain up to 10,000 files and folders and must fit in a 50 MiB transfer. Files excluded by `.gitignore`, `.env` files and their variants, and `node_modules` stay behind. The move stops if the folder contains links, special files, nested Git repositories, or names with colons or backslashes. If the other machine treats two names as the same file, the move also stops. In both cases the original thread stays active.

A Git checkout continues in a new worktree of the project with the same repository. After either kind of move, the copy here becomes read-only with a way to open it there.

If the thread's branch is already checked out on the other machine, that checkout is left alone and the new worktree starts without a branch, on the thread's commit. Scheduled tasks that send to the thread stay on this machine and turn off the next time they run, so create them again on the other machine. Ignored files such as `.env` stay behind, and a move larger than 50 MB asks you to push the branch first. A long conversation arrives with its most recent messages. Review comments, terminal excerpts and page annotations come along when LineCamp is up to date on both machines. Submodules are checked out on the other machine from their remotes according to its worktree submodule setting (a move with uncommitted submodule or parent gitlink changes is refused if that setting is **Skip**—commit the parent gitlink change or choose another submodule setting on the other machine), so commit and push any changes inside a submodule first; run `git submodule init -- <path>` there if you later run Git submodule commands in the moved worktree.

If the other machine's branch is not checked out there and has commits this one lacks, the move is refused and nothing changes on either side. Outside **No project**, the thread's folder must be a Git repository with at least one commit.

Update LineCamp on both machines before moving a thread with Git LFS files or subagent branches. Stage any renames, copies or deletions of LFS files before moving. Commit and push new or changed LFS content first. LFS files inside a submodule cannot move.

Git LFS files arrive as pointers. To download their contents, the other machine needs Git LFS installed and a trusted LFS endpoint. If the agent cannot verify the endpoint, it will ask you to confirm it before downloading.

Let subagents finish or stop them before moving. Their threads stay on the original machine. The conversation brings their tasks and last reports, with shorter summaries for older tasks when space is limited.

If a subagent’s separate checkout has only pushed commits that the thread’s branch lacks, the report gives the remote commit. Unpushed work travels as a branch named `linecamp/moved/…`. Its last commit includes any uncommitted changes. If the staged version differed, the preceding commit preserves it. These branches travel with the thread on later moves. The report lists work left behind, for example when a checkout contains unpushed LFS files or the bundle would exceed 50 MB.

If the other machine has one of these subagent branches checked out at a different commit, the move is refused. Switch that worktree to another branch before you try again.

Over a link with less than full access, the thread arrives limited the way that link's delegated work is: it runs at most in the link's mode, and its agent cannot change your other threads there or use that machine's links. Moving it from an app that is also connected to the other machine lifts this. Otherwise open the thread there and choose **Make it a normal thread**.

## Troubleshooting

- **The page does not load.** Run `linecamp status` on the server. It shows whether the service runs and which addresses it answers on.
- **The link says it expired.** Run `linecamp pair` again. Links last five minutes.
- **It works at home but not outside.** The network option only covers that network. Use Tailscale.
