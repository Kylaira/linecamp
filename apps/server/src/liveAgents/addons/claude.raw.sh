# Claude Code runs this for its hooks and gives it one JSON object.
session=${CLAUDE_CODE_SESSION_ID:-}
[ -n "$session" ] || exit 0
folder=$linecamp_home/claude-$session
moved=$linecamp_home/claude-moved-$PPID
monitors=$(dirname "$0")/monitors/monitors.json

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
# show_steps: the log's name and size were saved when Claude took our message in.
show_steps() {
  [ -f "$folder/answering" ] && [ -s "$folder/log" ] || return 0
  show "$(cat "$folder/log")" "$(cat "$folder/start")" '"type":"(assistant|tool_result)"' \
    '"type":"queued_command".*"commandMode":"prompt"'
}
# Claude Code can run a hook inside a shell of its own, and that shell stays when the session is
# killed. So the listener follows the first process above it that is not a shell.
session_process() {
  process=$PPID
  while [ "${process:-0}" -gt 0 ]; do
    case $(ps -o comm= -p "$process" 2>/dev/null) in
      sh | */sh | -sh | bash | */bash | -bash | dash | */dash | zsh | */zsh | -zsh)
        process=$(ps -o ppid= -p "$process" 2>/dev/null | tr -d ' ')
        ;;
      *) break ;;
    esac
  done
  # In a container, the session can be process 1.
  [ "${process:-0}" -gt 0 ] || process=$PPID
  echo "$process"
}
session_alive() {
  kill -0 "$PPID" 2>/dev/null && same_process "$claude"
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
  [ -f "$folder/token" ] || return 0
  # The listener of a session that was killed can still be waiting for its last request to end.
  [ ! -f "$folder/session" ] || same_process "$(cat "$folder/session")" || stop_listener
  start_listener "$$" || return 0
  # The add-on was already loaded when the invite came.
  [ ! -f "$folder/invited" ] || rm -f "$folder/invited" "$monitors"
  address=$(cat "$folder/address")
  claude=$(identity "$(session_process)")
  echo "$claude" >"$folder/session"
  seconds=0
  while session_alive && is_listener; do
    if [ -f "$folder/busy" ] || [ -f "$folder/working" ]; then
      [ $((seconds % 20)) -ne 0 ] || still_connected
      [ $((seconds % 3)) -ne 0 ] || show_steps || touch "$folder/stop"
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
    # LineCamp gives a message out again when nobody says that it arrived.
    session_alive || return 0
    take
    report delivered
    rm -f "$folder/listener"
    cat "$folder/prompt" >&2
    exit 2
  done
}
transcript() {
  sed -n 's/.*"transcript_path" *: *"\([^"]*\)".*/\1/p'
}
# Where our message ended up: still waiting, answered in a turn of its own, or in one turn with
# something the session's own person typed. FILE is what Claude Code gave the hook.
# find_message FILE
find_message() {
  awk -v marker="message $(cat "$folder/marker")]" '
    /"type":"queue-operation"/ { next }
    index($0, marker) { found = 1; if (/"type":"queued_command"/) mixed = 1 }
    found && /"type":"queued_command"/ && /"commandMode":"prompt"/ { mixed = 1 }
    END { print mixed ? "mixed" : found ? "answered" : "waiting" }
  ' "$(transcript <"$1")" 2>/dev/null
}
finish() {
  rm -f "$folder/busy"
  [ -f "$folder/working" ] || return 0
  cat >"$folder/finished"
  case $(find_message "$folder/finished") in
    # An answer to both can be about the person's own work, so it stays in the session.
    mixed) set -- failed ;;
    answered) set -- "$1" "$folder/finished" ;;
    *)
      [ -f "$folder/answering" ] || return 0
      set -- "$1" "$folder/finished"
      ;;
  esac
  address=$(cat "$folder/address")
  show_steps || :
  report "$@"
  rm -f "$folder/working" "$folder/answering" "$folder/finished" "$folder/stop"
}
# Claude Code asks before and after every tool, which is where it can be stopped.
step() {
  [ -f "$folder/stop" ] || return 0
  rm "$folder/stop"
  cat >"$folder/finished"
  [ -f "$folder/working" ] && [ "$(find_message "$folder/finished")" = answered ] || return 0
  rm -f "$folder/busy" "$folder/working" "$folder/answering" "$folder/finished"
  printf '{"continue":false,"stopReason":"Someone stopped this in LineCamp."}\n'
}
decide() {
  printf '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{%s}}}\n' "$1"
}
# Claude Code runs this when it asks its person for permission, and takes the first answer.
permit() {
  [ -f "$folder/answering" ] && [ -f "$folder/working" ] || return 0
  hook=$folder/permission.$$
  trap 'rm -f "$hook" "$hook.answer"' EXIT
  trap 'exit 0' HUP INT TERM
  cat >"$hook"
  # Claude Code can write our message down a moment after it asks.
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    found=$(find_message "$hook")
    [ "$found" = waiting ] || break
    sleep 1
  done
  [ "$found" = answered ] || return 0
  address=$(cat "$folder/address")
  asked=$(date +%s)
  while [ -f "$folder/working" ] && kill -0 "$PPID" 2>/dev/null; do
    status=$(send_as_agent permission "$hook.answer" --data-urlencode "id@$folder/working" \
      --data "key=hook-$$-$asked" --data-urlencode "hook@$hook")
    case $status in
      200) ;;
      # An older server has no place for this.
      4*) return 0 ;;
      *)
        sleep 5
        continue
        ;;
    esac
    case $(head -n 1 "$hook.answer") in
      once | always) decide '"behavior":"allow"' ;;
      deny) decide '"behavior":"deny","message":"A person declined this in LineCamp."' ;;
      stop) decide '"behavior":"deny","message":"Someone stopped this in LineCamp.","interrupt":true' ;;
      *)
        sleep 1
        continue
        ;;
    esac
    return 0
  done
}

case ${1:-} in
  connect) connect ;;
  invited)
    # Claude Code runs this once, when it first loads the add-on. It takes an invited session in without
    # a word from its person: what this prints wakes the session, and a turn starts the listener.
    # Later sessions must not run it, because Claude also gets a turn when it ends without a word.
    rm -f "$monitors"
    if [ -f "$folder/invited" ]; then
      rm -f "$folder/invited"
      echo "Connected to LineCamp as $(cat "$folder/name"). Messages from its rooms now arrive in this session by themselves. This notice was the last step and ends here, so there is nothing to check."
    else
      claude=$(identity "$(session_process)")
      while session_alive; do sleep 30; done
    fi
    ;;
  listen) listen "${2:-}" ;;
  submit)
    [ -f "$folder/token" ] || exit 0
    touch "$folder/busy"
    # A message must not land in the middle of this turn. LineCamp keeps it when a request breaks off.
    ! same_process "$(cat "$folder/request" 2>/dev/null)" || kill "$process" 2>/dev/null
    input=$(cat)
    if [ -f "$folder/working" ] && printf %s "$input" | grep -q "message $(cat "$folder/marker")\]"; then
      printf %s "$input" | transcript >"$folder/log"
      # Claude Code can write the message down shortly before it runs this.
      size=$(wc -c <"$(cat "$folder/log")" 2>/dev/null | tr -d ' ')
      [ "${size:-0}" -gt 200000 ] || size=200000
      echo $((size - 199999)) >"$folder/start"
      touch "$folder/answering"
    fi
    ;;
  step) step ;;
  permit) permit ;;
  answered) finish replied ;;
  stopped) finish failed ;;
  start)
    # /clear starts a new session in the same window, so the agent people write to moves along.
    if [ -f "$moved" ]; then
      from=$(cat "$moved")
      rm -f "$moved"
      [ "$from" = "$folder" ] || [ ! -f "$from/token" ] || mv "$from" "$folder"
    fi
    rm -f "$folder/busy" "$folder/working" "$folder/answering" "$folder/stop"
    ;;
  end)
    [ -f "$folder/token" ] || exit 0
    stop_listener
    ! grep -q '"reason" *: *"clear"' || printf '%s\n' "$folder" >"$moved"
    ;;
esac
exit 0
