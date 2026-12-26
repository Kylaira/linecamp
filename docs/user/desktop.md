# LineCamp desktop

> This page is about the desktop app, which is not part of this release. You can [build it from source](../operations/00_development.md), but we do not test it yet.

The macOS and Linux desktop apps connect to your LineCamp server using the same rooms and agents as the web app. Work runs on the selected host, so closing the app does not stop a server task.

Install the package provided by your workspace administrator and open LineCamp. Choose **Connect to server**, enter its address, and use a pairing code from the server's **Sharing & access** settings. The Owner who makes that code picks what this app can do. The app remembers the connection for subsequent launches; revoking its session removes access.

The app starts with local execution off. The macOS app connects to a Linux host; it does not run agents locally. On Linux, you can open **Settings → Environments** and enable the local environment to run agents on that computer. A computer hosting work must remain awake. Agent provider sign-ins belong to the host that runs them.

Private preview packages may be unsigned and do not update themselves. Get newer ones from your administrator.
