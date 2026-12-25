# Bringing in upstream changes

LineCamp is a fork of [T3 Code](https://github.com/pingdotgg/t3code), which changes by several hundred commits a day. A plain `git merge` of it clashes in thousands of files, because LineCamp renamed nearly every one. [`sync.sh`](../../scripts/upstream-sync/sync.sh) merges a copy of upstream that already has LineCamp's names, so the merge only clashes where LineCamp really differs.

## How it works

For the upstream commit LineCamp last merged and for the new one, the script makes a renamed copy: upstream's files with [`rename.py`](../../scripts/upstream-sync/rename.py) applied and without the paths in [`left-out.txt`](../../scripts/upstream-sync/left-out.txt). It then merges with the old copy as the base, LineCamp as one side and the new copy as the other.

The merge commit's second parent is the real upstream commit. That is how the next sync finds where this one stopped, so never squash or rebase a sync.

The first sync, 842 commits, clashed in 4,496 files as a plain merge and in 209 with this script. A trial with the next 8 commits clashed in none and took under three minutes.

## Do a sync

Use the Node.js and pnpm versions named in `package.json`. The script itself needs only git and python3.

```sh
git remote add upstream https://github.com/pingdotgg/t3code.git   # once
git fetch upstream --no-tags
git switch -c sync/<date> main
scripts/upstream-sync/sync.sh <upstream commit>
```

`--no-tags` matters: upstream has tags with the same names as ours (see [Release](./03_release.md)). Pick one commit and stay on it. Upstream moves while you work.

The script stops with the merge in your working tree and prints where its reports are. `git merge --abort` undoes it.

## After the merge

1. **Settle the clashes** (`git diff --name-only --diff-filter=U`). `merge.log` says why each file clashed.
   - In code, take upstream's version of the lines and put LineCamp's change back on top. LineCamp's changes are small on purpose.
   - In `docs/user`, `README.md` and `AGENTS.md`, keep LineCamp's wording and add upstream's new facts by hand.
   - LineCamp moved some of upstream's code to files of its own. A clash in the place it came from means the change belongs in the new place: search for the function upstream changed.
   - Never edit `LICENSE`. Keep `LICENSE-T3CODE`.
   - A file LineCamp deleted that upstream changed (`deleted-here-changed-upstream.txt`): add it to `left-out.txt`, run `git merge --abort` and start again. The list then covers it for good.
2. **Read the reports.**
   - `new-name-clashes.txt`: places where the rename may have guessed wrong. Fix the rule in `rename.py`, not the file, or the next sync undoes your fix.
   - `added-files.txt`: anything that belongs to upstream's website, hosted docs, relay, build cache or release jobs goes in `left-out.txt`.
   - `says-open-source.txt`: LineCamp is source available. Reword any new text that calls the product open source.
   - `new-addresses.txt`: web addresses new in upstream's code. For each one, find out what is sent and whether it is on by default. LineCamp sends nothing to upstream's servers or ours, so turn it off or point it at an address in [`homepage.ts`](../../packages/contracts/src/homepage.ts), and keep [What leaves your computer](../user/telemetry.md) true.
3. **Database migrations.** Upstream's list in `Migrations.ts` stays exactly upstream's. LineCamp's own migrations are numbered separately in [`LineCampMigrations.ts`](../../apps/server/src/persistence/LineCampMigrations.ts), so the two never compete for a number. A new database runs upstream's first and then LineCamp's. An existing one already has LineCamp's and gets upstream's new ones after them. The result must not depend on that order: the test "upgrades a 0.4.0 database" in `Migrations.test.ts` compares both schemas, and fails when a new upstream migration touches something a LineCamp migration also changed.
4. **Make it build.** `vp install`, then `vp run check`. Upstream's renames and moved modules show up here as errors in LineCamp's own files.
5. `vp run -r i18n:generate`, then `python3 -I scripts/upstream-sync/keep-translations.py`, then `vp fmt`. Generating puts every sentence the rename changed back to English, and the script restores its translations. `vp run i18n:check` must pass.
6. If `pnpm-lock.yaml` changed, `vp run licenses:sync`.
7. Run the tests of the server, the web app (unit and browser), each package, the desktop app and the phone apps, then try rooms, tasks and a connected agent in a browser against a throwaway data folder (see [Development](./00_development.md)).
   - Run a package's tests with its own `test` script. A bare `vp test run` there skips the shared setup and fails tests that are fine.
   - An upstream test that expects telemetry or relay tracing to be on needs `LINECAMP_TELEMETRY_HOST` in its environment: LineCamp keeps both off until a host is set.
   - An upstream test that starts the CLI as its own process gets the build we ship, which refuses `doctor`, `update`, `install` and a few more. If it tests one of those, start it with `--import` of `apps/server/src/testUtils/distribution.setup.ts`, as `entrypoint.test.ts` does. Some of these tests only run on Linux, so a Mac run does not show them.
   - On the throwaway server, switch off the real providers in **Settings → Providers** before the first message. A new thread asks the default provider for a title.
   - To try the Mac desktop app on a machine that has LineCamp installed, do not use `vp run start:desktop`: it registers a bundle with macOS under the installed app's id. After `vp run build`, start Electron itself from `apps/desktop` with `HOME` and `CFFIXED_USER_HOME` set to a throwaway folder: `node_modules/electron/dist/Electron.app/Contents/MacOS/Electron --use-mock-keychain dist-electron/main.cjs`. Pair it with the server's own port, not the dev web port, whose proxy turns the app's requests away.
8. Add what users gain to **Unreleased** in `CHANGELOG.md`, in plain words.
9. `git commit`. The script already wrote the message and recorded the upstream commit as the second parent.
10. **Before you merge another branch into the sync branch** (LineCamp's `main` after a release, or someone's fixes), run the privacy scan on that branch: a private name or network address in one of its commits stays in the history of everything merged after it, and the sync branch can then never be published. For addresses, `git log -p <sync branch>..<other branch> | grep -nE '100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.[0-9]+\.[0-9]+|192\.168\.'` must show only made-up ones.

## When a rule changes

A new rule in `rename.py` changes both renamed copies the same way, so the merge does not bring that change to LineCamp's existing files. Make it there by hand in the same commit.
