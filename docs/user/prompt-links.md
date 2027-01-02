# Prompt links

A prompt link opens LineCamp with a draft already written. Use one to share a prompt or save one you use often.

Links **never** send by themselves or change your permission mode, branch or worktree. They only open a draft for you to review.

## Create a link

- **From the composer**: Open the command palette and choose **Copy prompt link**, or **Copy prompt link with repo and model** in a project with a known source control host.
- **From a sent message**: Click **Copy prompt link**.
- **By hand**: Put the address of your own server in front and URL-encode the prompt.

```text
http://localhost:13773/new?prompt=Rate%20my%20swearing
http://localhost:13773/new?prompt=Fix%20the%20build&repo=owner/name&provider=codex&model=gpt-5.5
http://localhost:13773/new?pr=owner/name/123&prompt=Fix%20the%20failing%20check
```

| Parameter  | Description                                                       |
| ---------- | ----------------------------------------------------------------- |
| `prompt`   | Draft text (up to 8,000 characters). Required unless `pr` is set. |
| `repo`     | Repository: `owner/name` on GitHub, or a repository URL.          |
| `provider` | Provider ID (e.g. `codex`, `claude`).                             |
| `model`    | Model ID or name for that provider.                               |
| `pr`       | Pull request: `owner/name/123` on GitHub, or a pull request URL.  |

## How links open

- **No `repo`**: Opens a no-project draft on your last-used machine.
- **`repo`**: Opens in your most recent project for that repo, or offers **Clone** or **Use without project**.
- **`provider` / `model`**: Used if you have set them up. Otherwise you get your default and a notice.
- **`pr`**: Opens the thread linked to that PR. If there is none, it prepares a new worktree draft on the PR branch after you confirm.

`repo` and `pr` URLs work on any source control host LineCamp supports, such as GitLab or Bitbucket Cloud. A self-hosted server at an address like `git.example.com` works once you have a project from it and that project's computer is [signed in to the server](./source-control.md). Links to other hosts are refused. A repository off GitHub is always shown with its host.

LineCamp removes invisible characters, such as zero-width and hidden tag characters, and warns you if a prompt had them.

## Share a thread

**Copy thread** copies a link to that thread. It opens in LineCamp and pastes into any composer as a thread chip. Only someone with access to the machine that runs the thread can open it.
