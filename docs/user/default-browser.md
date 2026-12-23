# Use LineCamp as your default browser

> This page is about the desktop app, which is not part of this release. You can [build it from source](../operations/00_development.md), but we do not test it yet.

On macOS, you can set the LineCamp desktop app as your default web browser so links from other apps and local HTML files open directly in LineCamp.

## Enable

Choose **LineCamp** in **System Settings → Desktop & Dock → Default web browser** (switch back there anytime).

## How links open

- If the active thread has its browser panel open, the link opens as a new tab there; otherwise LineCamp opens a new no-project thread with the browser panel maximized so you can ask an agent about the page right away.
- Pull request links for connected projects open in the PR view (when **Open pull requests in LineCamp** is enabled).
- [Prompt links](./prompt-links.md) open as a draft.
