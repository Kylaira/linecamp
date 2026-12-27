#!/bin/sh
# Installs or updates the LineCamp server on a 64-bit Intel or AMD Linux computer.
#
#   curl -fsSL https://raw.githubusercontent.com/kylaira/linecamp/main/scripts/install.sh | sh
#
# Options, after `| sh -s --`:
#   VERSION       install this version instead of the newest one
#   --lan         also accept connections from other devices on your network
#   --uninstall   stop and remove the service and the command; keeps your data
#   --help        show this text
#
# It runs as you, never asks for your password, and changes only these places:
#   ~/.linecamp                              the program and your data
#   ~/.local/bin/linecamp                    the command
#   ~/.config/systemd/user/linecamp.service  what starts it when the computer starts
#
# Environment:
#   LINECAMP_HOME          another data folder (default: ~/.linecamp)
#   LINECAMP_RELEASE_URL   another place to download releases from
set -eu

repo="kylaira/linecamp"
releases="${LINECAMP_RELEASE_URL:-https://github.com/${repo}/releases}"
home="${LINECAMP_HOME:-$HOME/.linecamp}"
unit="linecamp.service"
unit_file="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/${unit}"
bin_dir="$HOME/.local/bin"
command_file="${bin_dir}/linecamp"
# The first two lines of the command this script writes. Anything else there is somebody else's.
command_mark="# Written by the LineCamp installer."

say() { printf '%s\n' "$*"; }
fail() {
  printf '\nLineCamp was not installed: %s\n' "$*" >&2
  exit 1
}
usage() {
  cat <<'USAGE'
Usage: install.sh [VERSION] [--lan] [--uninstall]

  VERSION       install this version instead of the newest one
  --lan         also accept connections from other devices on your network
  --uninstall   stop and remove the service and the command; keeps your data
USAGE
}

owns_command() {
  [ -f "$command_file" ] && [ "$(sed -n 2p "$command_file")" = "$command_mark" ]
}
# The version the service runs now, or nothing.
installed_version() {
  [ -f "${home}/runtime/service-state.json" ] || return 0
  tr -d ' \n' < "${home}/runtime/service-state.json" | sed -n 's/.*"activeVersion":"\([^"]*\)".*/\1/p'
}

fetch_once() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsS --max-time 5 "$1"
  else
    wget -q --tries=1 --timeout=5 "$1" -O -
  fi
}
fetch() {
  if command -v curl >/dev/null 2>&1; then
    # Starts over when nothing arrives for 30 seconds.
    curl -fsSL --retry 3 --connect-timeout 20 --speed-limit 1 --speed-time 30 -H "Accept: ${3:-*/*}" "$1" -o "$2"
  elif command -v wget >/dev/null 2>&1; then
    wget -q --tries=3 --timeout=20 --header="Accept: ${3:-*/*}" "$1" -O "$2"
  else
    fail "it needs curl or wget."
  fi
}

# Whether the server answers, as this version.
answers() {
  origin="$(cat "${home}/userdata/server-runtime.json" 2>/dev/null | tr ',{' '\n\n' | sed -n 's/^ *"origin" *: *"\([^"]*\)".*/\1/p')"
  [ -n "$origin" ] || return 1
  fetch_once "${origin}/.well-known/linecamp/environment" 2>/dev/null | grep -q "\"serverVersion\":\"$1\""
}

uninstall() {
  if [ -e "$unit_file" ]; then
    systemctl --user disable --now "$unit" || fail "the service did not stop, so nothing was removed."
    rm -f "$unit_file"
    systemctl --user daemon-reload
  fi
  rm -f "${home}/runtime/service-state.json"
  if owns_command; then rm -f "$command_file"; fi
  say "LineCamp is removed. Your projects and chats are still in ${home}."
  say "Delete that folder too if you do not want them any more."
}

# newer ONE OTHER: a test version such as 1.2.0-rc.1 comes before 1.2.0. sort knows that with a ~.
newer() {
  [ "$(printf '%s\n%s\n' "$1" "$2" | sed 's/-/~/' | sort -V | tail -n 1)" = "$(say "$1" | sed 's/-/~/')" ]
}

main() {
  version=""
  lan=false
  remove=false
  for argument in "$@"; do
    case "$argument" in
      --lan) lan=true ;;
      --uninstall) remove=true ;;
      -h | --help) usage; exit 0 ;;
      -*) usage >&2; exit 2 ;;
      *) version="${argument#v}" ;;
    esac
  done
  case "$home" in /*) ;; *) fail "LINECAMP_HOME must be a full path, starting with /." ;; esac

  if "$remove"; then uninstall; exit 0; fi

  [ "$(uname -s)" = Linux ] || fail "this release runs on Linux only."
  case "$(uname -m)" in x86_64 | amd64) ;; *) fail "this release runs on 64-bit Intel and AMD computers only, not $(uname -m)." ;; esac
  for tool in tar sha256sum systemctl; do
    command -v "$tool" >/dev/null 2>&1 || fail "it needs ${tool}."
  done
  # Agents run commands as this user, and the service has to outlive a sign-out. Check before downloading.
  if [ ! -e "$unit_file" ]; then
    user="$(id -un)"
    if [ "$(id -u)" = 0 ]; then
      fail "you are root, and agents would run every command as root.
Make a normal user, sign in as that user over SSH (not with su), then install again:

  adduser linecamp"
    fi
    if [ "$(loginctl show-user "$user" --property=Linger --value 2>/dev/null)" != yes ] &&
      ! loginctl --no-ask-password enable-linger "$user" >/dev/null 2>&1; then
      fail "this computer stops your programs when you sign out.
Run this once to allow LineCamp to keep running, then install again:

  sudo loginctl enable-linger ${user}"
    fi
  fi
  if [ -e "$command_file" ] && ! owns_command; then
    fail "${command_file} already exists and is not ours. Move it away, then run this again."
  fi

  # Not in /tmp: that is often in memory, and too small on a small computer.
  cache="${XDG_CACHE_HOME:-$HOME/.cache}"
  mkdir -p "$cache"
  tmp="$(mktemp -d "${cache}/linecamp-install.XXXXXX")"
  trap 'rm -rf "$tmp"' EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 141' PIPE
  trap 'exit 143' TERM

  if [ -z "$version" ]; then
    fetch "${releases}/latest" "${tmp}/latest" application/json || fail "could not reach ${releases}."
    version="$(tr ',{' '\n\n' < "${tmp}/latest" | sed -n 's/^ *"tag_name" *: *"v\([^"]*\)".*/\1/p' | head -n 1)"
  fi
  case "$version" in
    "" | *[!0-9A-Za-z.+-]*) fail "there is no release to install at ${releases}." ;;
  esac

  current=""
  if [ -e "$unit_file" ]; then current="$(installed_version)"; fi
  if [ "$current" = "$version" ]; then
    say "LineCamp ${version} is already installed."
  elif [ -n "$current" ] && newer "$current" "$version"; then
    fail "you have ${current}, which is newer than ${version}. Going back could damage your data."
  else
    archive="lc-${version}-linux-x64.tar.gz"
    say "Downloading LineCamp ${version}..."
    for file in SHA256SUMS SOURCE_REVISION "$archive"; do
      fetch "${releases}/download/v${version}/${file}" "${tmp}/${file}" ||
        fail "could not download ${file} for version ${version}."
    done
    checksum="$(sed -n "s/^\([0-9a-f]\{64\}\) [ *]${archive}\$/\1/p" "${tmp}/SHA256SUMS")"
    [ -n "$checksum" ] || fail "the release has no checksum for ${archive}."
    [ "$(sha256sum < "${tmp}/${archive}" | cut -d' ' -f1)" = "$checksum" ] ||
      fail "the download is damaged: its checksum does not match."
    revision="$(cat "${tmp}/SOURCE_REVISION")"

    mkdir "${tmp}/program"
    tar -xzf "${tmp}/${archive}" -C "${tmp}/program" --strip-components=1
    "${tmp}/program/linecamp" --version >/dev/null || fail "the program does not run on this computer."

    if [ -n "$current" ]; then
      say "Updating from ${current}. A running chat is paused for a moment."
      set -- upgrade --yes
    else
      say "Setting up the service..."
      set -- install
    fi
    LINECAMP_HOME="$home" "${tmp}/program/linecamp" service "$@" \
      --local-archive "${tmp}/${archive}" --sha256 "$checksum" --source-revision "$revision" ||
      fail "the service could not be set up. The message above says why."
  fi

  mkdir -p "$bin_dir"
  quoted_home="$(printf '%s' "$home" | sed "s/'/'\\\\''/g")"
  {
    say '#!/bin/sh'
    say "$command_mark"
    say "LINECAMP_HOME='${quoted_home}' exec '${quoted_home}/runtime/versions/${version}/linecamp' \"\$@\""
  } > "${tmp}/command"
  chmod 755 "${tmp}/command"
  mv -f "${tmp}/command" "$command_file"

  if "$lan" && ! grep -qx 'LINECAMP_LAN=true' "${home}/service.env" 2>/dev/null; then
    grep -v '^ *LINECAMP_LAN *=' "${home}/service.env" 2>/dev/null > "${tmp}/service.env" || true
    say 'LINECAMP_LAN=true' >> "${tmp}/service.env"
    cat "${tmp}/service.env" > "${home}/service.env"
    systemctl --user restart "$unit" || fail "the service did not restart after turning on network access."
  fi

  # A big database can take a while to update, so only say what is known after a minute.
  ready=false
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30; do
    if answers "$version"; then ready=true; break; fi
    sleep 2
  done

  shown=linecamp
  case ":${PATH}:" in *":${bin_dir}:"*) ;; *) shown="$command_file" ;; esac
  say ""
  if "$ready"; then
    say "LineCamp ${version} is running and starts with this computer."
  else
    say "LineCamp ${version} is installed but has not answered yet. See how it is doing with:"
    say ""
    say "  ${shown} service status"
  fi
  say ""
  say "Open it in a browser with a one-time link:"
  say ""
  say "  ${shown} pair"
  say ""
  if [ "$shown" != linecamp ]; then
    say "Add ${bin_dir} to your PATH to type just \"linecamp\"."
  fi
}

# Called last, so a download that stops halfway runs nothing.
main "$@"
