#!/bin/sh
# Adds the LineCamp add-on to one agent tool on this computer: pi, opencode or claude. It only adds its
# own files and never replaces a file that LineCamp did not write. Codex needs no add-on.
set -eu

address=${1:-}
case $address in
  http://* | https://*) ;;
  *)
    echo "Use the whole line shown in LineCamp." >&2
    exit 1
    ;;
esac
address=${address%/}

# download NAME FILE
download() {
  if [ -e "$2" ] && ! head -n 2 "$2" | grep -q linecamp-live-agent; then
    echo "$2 is not from LineCamp, so it was left alone." >&2
    exit 1
  fi
  mkdir -p "$(dirname "$2")"
  temporary=$(mktemp "$(dirname "$2")/.linecamp.XXXXXX")
  if ! curl -fsSL "$address/api/live-agents/$1" -o "$temporary" ||
    ! head -n 2 "$temporary" | grep -q linecamp-live-agent; then
    rm -f "$temporary"
    echo "The add-on could not be downloaded from $address." >&2
    exit 1
  fi
  # A tool loads a replaced file again, which breaks off what its add-on is doing.
  if cmp -s "$temporary" "$2"; then
    rm -f "$temporary"
    return
  fi
  chmod 644 "$temporary"
  mv "$temporary" "$2"
}

install_claude() {
  claude=$(command -v claude || :)
  [ -n "$claude" ] || claude=$HOME/.local/bin/claude
  if [ ! -x "$claude" ]; then
    echo "Claude Code was not found for this account." >&2
    exit 1
  fi
  market=${XDG_CONFIG_HOME:-$HOME/.config}/linecamp/claude
  plugin=$market/linecamp
  mkdir -p "$market/.claude-plugin" "$plugin/.claude-plugin" "$plugin/commands" "$plugin/hooks" "$plugin/monitors"
  download claude.sh "$plugin/linecamp.sh"
  cat >"$market/.claude-plugin/marketplace.json" <<'JSON'
{ "name": "linecamp", "owner": { "name": "LineCamp" }, "plugins": [{ "name": "linecamp", "source": "./linecamp", "description": "Connect an open session to a LineCamp room" }] }
JSON
  # Claude Code only takes a changed plugin when its version changes.
  cat >"$plugin/.claude-plugin/plugin.json" <<JSON
{ "name": "linecamp", "version": "1.0.$(cksum <"$plugin/linecamp.sh" | cut -d ' ' -f 1)", "description": "Connect an open session to a LineCamp room" }
JSON
  cat >"$plugin/commands/connect.md" <<'MARKDOWN'
---
description: Connect this session to a LineCamp room
argument-hint: ADDRESS CODE
disable-model-invocation: true
---

The LineCamp add-on did not run. Say that hooks have to be allowed in Claude Code to connect to LineCamp, and do nothing else.
MARKDOWN
  cat >"$plugin/monitors/monitors.json" <<'JSON'
[{ "name": "linecamp", "description": "LineCamp", "command": "sh \"${CLAUDE_PLUGIN_ROOT}/linecamp.sh\" invited" }]
JSON
  cat >"$plugin/hooks/hooks.json" <<'JSON'
{
  "hooks": {
    "UserPromptExpansion": [
      {
        "matcher": "linecamp:connect",
        "hooks": [
          { "type": "command", "command": "sh \"${CLAUDE_PLUGIN_ROOT}/linecamp.sh\" connect", "timeout": 60 },
          { "type": "command", "command": "sh \"${CLAUDE_PLUGIN_ROOT}/linecamp.sh\" listen fresh", "asyncRewake": true, "timeout": 2000000 }
        ]
      }
    ],
    "SessionStart": [
      {
        "hooks": [
          { "type": "command", "command": "sh \"${CLAUDE_PLUGIN_ROOT}/linecamp.sh\" start" },
          { "type": "command", "command": "sleep 1; sh \"${CLAUDE_PLUGIN_ROOT}/linecamp.sh\" listen", "asyncRewake": true, "timeout": 2000000 }
        ]
      }
    ],
    "UserPromptSubmit": [
      {
        "hooks": [
          { "type": "command", "command": "sh \"${CLAUDE_PLUGIN_ROOT}/linecamp.sh\" submit" },
          { "type": "command", "command": "sleep 1; sh \"${CLAUDE_PLUGIN_ROOT}/linecamp.sh\" listen", "asyncRewake": true, "timeout": 2000000 }
        ]
      }
    ],
    "PreToolUse": [{ "hooks": [{ "type": "command", "command": "sh \"${CLAUDE_PLUGIN_ROOT}/linecamp.sh\" step" }] }],
    "PostToolUse": [{ "hooks": [{ "type": "command", "command": "sh \"${CLAUDE_PLUGIN_ROOT}/linecamp.sh\" step" }] }],
    "PermissionRequest": [
      { "hooks": [{ "type": "command", "command": "sh \"${CLAUDE_PLUGIN_ROOT}/linecamp.sh\" permit", "timeout": 2000000 }] }
    ],
    "Stop": [
      {
        "hooks": [
          { "type": "command", "command": "sh \"${CLAUDE_PLUGIN_ROOT}/linecamp.sh\" answered" },
          { "type": "command", "command": "sleep 1; sh \"${CLAUDE_PLUGIN_ROOT}/linecamp.sh\" listen", "asyncRewake": true, "timeout": 2000000 }
        ]
      }
    ],
    "StopFailure": [{ "hooks": [{ "type": "command", "command": "sh \"${CLAUDE_PLUGIN_ROOT}/linecamp.sh\" stopped" }] }],
    "Interrupt": [{ "hooks": [{ "type": "command", "command": "sh \"${CLAUDE_PLUGIN_ROOT}/linecamp.sh\" stopped" }] }],
    "SessionEnd": [{ "hooks": [{ "type": "command", "command": "sh \"${CLAUDE_PLUGIN_ROOT}/linecamp.sh\" end" }] }]
  }
}
JSON
  if ! { "$claude" plugin marketplace add "$market" && "$claude" plugin install linecamp@linecamp; } >/dev/null 2>&1 ||
    ! { "$claude" plugin marketplace update linecamp && "$claude" plugin update linecamp@linecamp; } >/dev/null 2>&1; then
    echo "Claude Code did not accept the add-on. Update Claude Code, then run this line again." >&2
    exit 1
  fi
}

case ${2:-} in
  pi)
    download pi.js "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/extensions/linecamp.js"
    echo "The add-on is in place. In the open Pi session, type /reload."
    ;;
  opencode)
    download opencode.js "${XDG_CONFIG_HOME:-$HOME/.config}/opencode/plugins/linecamp.js"
    echo "The add-on is in place."
    ;;
  claude)
    install_claude
    echo "The add-on is in place. In the open Claude Code session, type /reload-plugins."
    ;;
  *)
    echo "Pick the agent's tool in LineCamp and use the whole line it shows." >&2
    exit 1
    ;;
esac
echo "Then type the last line from LineCamp in that session."
