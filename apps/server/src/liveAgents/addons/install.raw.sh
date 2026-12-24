#!/bin/sh
# Adds the LineCamp add-on to the agent tools on this computer. It only adds its own files and never
# replaces a file that LineCamp did not write. Codex needs no add-on.
set -eu

address=${1:-}
case $address in
  http://* | https://*) ;;
  *)
    echo "Use the whole line shown in LineCamp, with the address at the end." >&2
    exit 1
    ;;
esac
address=${address%/}
found=0

# download NAME FILE
download() {
  if [ -e "$2" ] && ! head -n 2 "$2" | grep -q linecamp-live-agent; then
    echo "$2 is not from LineCamp, so it was left alone." >&2
    return 1
  fi
  mkdir -p "$(dirname "$2")"
  temporary=$(mktemp "$(dirname "$2")/.linecamp.XXXXXX")
  if ! curl -fsSL "$address/api/live-agents/$1" -o "$temporary" ||
    ! head -n 2 "$temporary" | grep -q linecamp-live-agent; then
    rm -f "$temporary"
    echo "The add-on could not be downloaded from $address." >&2
    exit 1
  fi
  chmod 644 "$temporary"
  mv "$temporary" "$2"
}

pi_folder=${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}
if command -v pi >/dev/null 2>&1 || [ -d "$pi_folder" ]; then
  if download pi.js "$pi_folder/extensions/linecamp.js"; then
    found=1
    echo "Pi is ready. In an open Pi session, type /reload first."
  fi
fi

opencode_folder=${XDG_CONFIG_HOME:-$HOME/.config}/opencode
if command -v opencode >/dev/null 2>&1 || [ -x "$HOME/.opencode/bin/opencode" ] || [ -d "$opencode_folder" ]; then
  if download opencode.js "$opencode_folder/plugins/linecamp.js"; then
    found=1
    echo "OpenCode is ready."
  fi
fi

claude=$(command -v claude || :)
[ -n "$claude" ] || [ ! -x "$HOME/.local/bin/claude" ] || claude=$HOME/.local/bin/claude
if [ -n "$claude" ]; then
  market=${XDG_CONFIG_HOME:-$HOME/.config}/linecamp/claude
  plugin=$market/linecamp
  mkdir -p "$market/.claude-plugin" "$plugin/.claude-plugin" "$plugin/commands" "$plugin/hooks"
  if download claude.sh "$plugin/linecamp.sh"; then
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
    "Stop": [{ "hooks": [{ "type": "command", "command": "sh \"${CLAUDE_PLUGIN_ROOT}/linecamp.sh\" answered" }] }],
    "StopFailure": [{ "hooks": [{ "type": "command", "command": "sh \"${CLAUDE_PLUGIN_ROOT}/linecamp.sh\" stopped" }] }],
    "Interrupt": [{ "hooks": [{ "type": "command", "command": "sh \"${CLAUDE_PLUGIN_ROOT}/linecamp.sh\" stopped" }] }],
    "SessionEnd": [{ "hooks": [{ "type": "command", "command": "sh \"${CLAUDE_PLUGIN_ROOT}/linecamp.sh\" end" }] }]
  }
}
JSON
    if { "$claude" plugin marketplace add "$market" && "$claude" plugin install linecamp@linecamp; } >/dev/null 2>&1 &&
      { "$claude" plugin marketplace update linecamp && "$claude" plugin update linecamp@linecamp; } >/dev/null 2>&1; then
      found=1
      echo "Claude Code is ready. In an open session, type /reload-plugins first."
    else
      echo "Claude Code did not accept the add-on. Update Claude Code, then run this line again." >&2
    fi
  fi
fi

if [ "$found" = 0 ]; then
  echo "Pi, OpenCode and Claude Code were not found for this account. Codex needs no add-on." >&2
  exit 1
fi
echo "Now type the line from LineCamp in the session you want to connect."
