# Release

A release is one Linux x64 archive on GitHub, plus the files the [install script](../../scripts/install.sh) checks it with. There are no channels and no automatic releases.

## What a release holds

| File                                  | What it is                                                                |
| ------------------------------------- | ------------------------------------------------------------------------- |
| `linecamp-<version>-linux-x64.tar.gz` | The server and its web app. The program inside must stay named `linecamp` |
| `SHA256SUMS`                          | One line: the archive's checksum, two spaces, its file name               |
| `SOURCE_REVISION`                     | The full commit it was built from. The server refuses a mismatch          |

The tag is `v<version>`, and the version is plain `X.Y.Z`. The script installs whatever GitHub marks as the latest release.

## Prepare it

1. Pick the next version. A fix raises the last number. A new feature raises the middle one.
2. In [CHANGELOG.md](../../CHANGELOG.md), rename **Unreleased** to the version and today's date, then add a new empty **Unreleased** above it.
3. Set the same version in the `package.json` of `apps/server`, `apps/desktop`, `apps/web` and `packages/contracts`: `node scripts/update-release-package-versions.ts X.Y.Z`.
4. Commit, and wait for the tests to pass on that commit.

## Build it

Build on Ubuntu 22.04 or another system with an equally old glibc, from a clean clone of the commit you will tag. You need Rust, `patchelf`, `pkg-config`, a C++ compiler, and the Node.js and pnpm versions named in `package.json`.

```sh
scripts/build-linux-release.sh 0.1.1
```

It writes the three files to `release/0.1.1/`.

## Check it

On a machine or VM that does not run LineCamp, serve the folder and point the installer at it with `LINECAMP_RELEASE_URL`. Then check each of these by hand:

1. A new install, `linecamp pair`, and the page in a browser.
2. An update from the last release. Chats and settings are still there.
3. `--lan`, from another device.
4. `--uninstall`, then a new install that finds the old data.

## Publish it

Tag the commit you built, push the tag, and create a GitHub release from it with the three files. Use that version's part of the changelog as the text, and mark it as the latest release.

The upstream project has tags with the same names, such as `v0.1.1`. A clone that fetched from it holds theirs, so tag and push from a clone that did not. Push one tag by name, never `--tags`.

## Rules that outlive one release

- **Versions only go up.** The service refuses an archive that is not newer than what runs.
- **Never edit a frozen migration or policy fixture.** `apps/server/src/policy/fixtures/v*.json` are snapshots from shipped releases.
- **Keep `engines.node` exact.** The program is built into that Node version and rejects another.
- **Never put `LINECAMP_CLERK_*`, relay or telemetry keys in the build.** Without them those features stay off.
