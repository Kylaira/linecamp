#!/usr/bin/env bash
# Builds the three files of a Linux x64 release into release/<version>/.
# See docs/operations/03_release.md for what the machine needs and how to check the result.
set -euo pipefail

version="${1:?Usage: scripts/build-linux-release.sh X.Y.Z}"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "The version must look like 0.1.0." >&2; exit 2; }
cd "$(dirname "$0")/.."

[[ "$(uname -sm)" == "Linux x86_64" ]] || { echo "Build this on 64-bit Intel or AMD Linux." >&2; exit 1; }
for tool in cargo git node patchelf pnpm sha256sum; do
  command -v "$tool" >/dev/null || { echo "This build needs ${tool}." >&2; exit 1; }
done
[[ -z "$(git status --porcelain)" ]] || { echo "Commit or remove your changes first; a release is built from one commit." >&2; exit 1; }
# These would put somebody's hosted services or keys into every copy.
if [[ -e .env || -e .env.local ]] || env | grep -qE '^(LINECAMP_CLERK|LINECAMP_RELAY|LINECAMP_.*OTLP|LINECAMP_POSTHOG)'; then
  echo "Remove .env files and LINECAMP_CLERK, relay and telemetry variables first." >&2
  exit 1
fi

revision="$(git rev-parse HEAD)"
output="release/${version}"
export CI=1 APP_VERSION="$version" LINECAMP_BUILD_DISTRIBUTION=linecamp LINECAMP_BUILD_SOURCE_REVISION="$revision"

pnpm install --frozen-lockfile
# The build scripts call `vp` themselves.
export PATH="$PWD/node_modules/.bin:$PATH"
pnpm run build:resource-monitor
monitor="apps/server/dist/resource-monitor/linux-x64"

pnpm exec vp run --filter @linecamp/web build
node apps/server/scripts/cli.ts build --verbose
node apps/server/scripts/cli.ts build-exe --verbose
mkdir -p "$monitor" "$output"
cp native/resource-monitor/target/release/lc-resource-monitor "$monitor/"
node scripts/build-cli-archive.ts --platform linux --arch x64 --version "$version" --output-dir "$output"

printf '%s\n' "$revision" > "${output}/SOURCE_REVISION"
(cd "$output" && sha256sum "lc-${version}-linux-x64.tar.gz" > SHA256SUMS)
echo "Wrote ${output}:"
ls -l "$output"
