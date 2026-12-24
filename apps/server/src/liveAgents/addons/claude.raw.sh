# Claude Code runs this for its hooks and gives it one JSON object.
session=${CLAUDE_CODE_SESSION_ID:-}
[ -n "$session" ] || exit 0
folder=$linecamp_home/claude-$session
moved=$linecamp_home/claude-moved-$PPID

block() {
  printf '{"decision":"block","reason":"%s"}\n' "$(printf %s "$1" | tr '\n' ' ' | sed 's/[\\"]/\\&/g')"
}
connect() {
  input=$(sed -n 's/.*"command_args" *: *"\([^"\\]*\)".*/\1/p')
  set -f
  # shellcheck disable=SC2086 -- The address and the code are two words.
  set -- $input
  set +f
  if [ "${1:-}" = off ]; then
    stop_listener
    rm -rf "$folder"
    block "This session no longer answers in LineCamp."
    return
  fi
  address=${1:-}
  address=${address%/}
  if message=$(join claude "${2:-}" "$(basename "$PWD")"); then
    touch "$folder/fresh"
    block "Connected to LineCamp as $(cat "$folder/name"). People in its rooms can now write to this session."
  else
    block "$message"
  fi
}
# Runs in the background while the session is open. Exit code 2 wakes Claude with the message.
listen() {
  if [ "${1:-}" = fresh ]; then
    seconds=0
    until [ -f "$folder/fresh" ]; do
      [ "$seconds" -lt 60 ] || return 0
      sleep 1
      seconds=$((seconds + 1))
    done
    rm -f "$folder/fresh"
  fi
  [ -f "$folder/token" ] && start_listener "$$" || return 0
  address=$(cat "$folder/address")
  seconds=0
  while kill -0 "$PPID" 2>/dev/null && is_listener; do
    if [ -f "$folder/busy" ] || [ -f "$folder/working" ]; then
      [ $((seconds % 20)) -ne 0 ] || still_connected
      sleep 1
      seconds=$((seconds + 1))
      # Claude never took the message in, so stop waiting for its answer.
      if [ "$seconds" -ge 600 ] && [ ! -f "$folder/busy" ]; then
        rm -f "$folder/working" "$folder/answering"
      fi
      continue
    fi
    seconds=0
    if ! next; then
      forget
      return 0
    fi
    [ -s "$folder/message" ] || continue
    take
    report delivered
    rm -f "$folder/listener"
    cat "$folder/prompt" >&2
    exit 2
  done
}
# Where our message ended up: still waiting, answered in a turn of its own, or in one turn with
# something the session's own person typed.
find_message() {
  awk -v marker="message $(cat "$folder/marker")]" '
    /"type":"queue-operation"/ { next }
    index($0, marker) { found = 1; if (/"type":"queued_command"/) mixed = 1 }
    found && /"type":"queued_command"/ && /"commandMode":"prompt"/ { mixed = 1 }
    END { print mixed ? "mixed" : found ? "answered" : "waiting" }
  ' "$(sed -n 's/.*"transcript_path" *: *"\([^"]*\)".*/\1/p' "$folder/finished")" 2>/dev/null
}
finish() {
  rm -f "$folder/busy"
  [ -f "$folder/working" ] || return 0
  cat >"$folder/finished"
  case $(find_message) in
    # An answer to both can be about the person's own work, so it stays in the session.
    mixed) set -- failed ;;
    answered) set -- "$1" "$folder/finished" ;;
    *)
      [ -f "$folder/answering" ] || return 0
      set -- "$1" "$folder/finished"
      ;;
  esac
  address=$(cat "$folder/address")
  report "$@"
  rm -f "$folder/working" "$folder/answering" "$folder/finished"
}

case ${1:-} in
  connect) connect ;;
  listen) listen "${2:-}" ;;
  submit)
    [ -f "$folder/token" ] || exit 0
    touch "$folder/busy"
    # A message must not land in the middle of this turn. LineCamp keeps it when a request breaks off.
    kill "$(cat "$folder/request" 2>/dev/null)" 2>/dev/null
    if [ -f "$folder/working" ] && grep -q "message $(cat "$folder/marker")\]"; then
      touch "$folder/answering"
    fi
    ;;
  answered) finish replied ;;
  stopped) finish failed ;;
  start)
    # /clear starts a new session in the same window, so the agent people write to moves along.
    if [ -f "$moved" ]; then
      from=$(cat "$moved")
      rm -f "$moved"
      [ "$from" = "$folder" ] || [ ! -f "$from/token" ] || mv "$from" "$folder"
    fi
    rm -f "$folder/busy" "$folder/working" "$folder/answering"
    ;;
  end)
    [ -f "$folder/token" ] || exit 0
    stop_listener
    ! grep -q '"reason" *: *"clear"' || printf '%s\n' "$folder" >"$moved"
    ;;
esac
exit 0
