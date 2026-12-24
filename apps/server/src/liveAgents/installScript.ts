import { LIVE_AGENT_ADDON_PREFIX } from "@linecamp/contracts";

/**
 * Runs on the computer an agent already works on. It only adds one file for each tool it finds and
 * never replaces a file that LineCamp did not write.
 */
export const liveAgentInstallScript = `#!/bin/sh
# Adds the LineCamp add-on to the agent tools on this computer.
set -eu

address=\${1:-}
case "$address" in
  http://*|https://*) ;;
  *) echo "Use the whole line shown in LineCamp, with the address at the end." >&2; exit 1 ;;
esac
address=\${address%/}

found=0
add() {
  tool=$1
  folder=$2
  next=$3
  file="$folder/linecamp.js"
  if [ -e "$file" ] && ! head -n 1 "$file" | grep -q '^// linecamp-live-agent'; then
    echo "$file is not from LineCamp, so it was left alone." >&2
    return 0
  fi
  mkdir -p "$folder"
  temporary=$(mktemp "$folder/.linecamp.XXXXXX")
  if ! curl -fsSL "$address${LIVE_AGENT_ADDON_PREFIX}/$tool.js" -o "$temporary" ||
    ! head -n 1 "$temporary" | grep -q '^// linecamp-live-agent'; then
    rm -f "$temporary"
    echo "The add-on could not be downloaded from $address." >&2
    exit 1
  fi
  chmod 644 "$temporary"
  mv "$temporary" "$file"
  found=1
  echo "$next"
}

pi_folder=\${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}
if command -v pi >/dev/null 2>&1 || [ -d "$pi_folder" ]; then
  add pi "$pi_folder/extensions" "Pi is ready. In an open Pi session, type /reload first."
fi
opencode_folder=\${XDG_CONFIG_HOME:-$HOME/.config}/opencode
if command -v opencode >/dev/null 2>&1 || [ -x "$HOME/.opencode/bin/opencode" ] || [ -d "$opencode_folder" ]; then
  add opencode "$opencode_folder/plugins" "OpenCode is ready."
fi
if [ "$found" = 0 ]; then
  echo "Neither Pi nor OpenCode was found for this account." >&2
  exit 1
fi
echo "Now type the /linecamp line from LineCamp in the session you want to connect."
`;
