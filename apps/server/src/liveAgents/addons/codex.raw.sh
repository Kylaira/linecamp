codex_process() {
  process=$$
  while [ "${process:-1}" -gt 1 ]; do
    case $(ps -o comm= -p "$process") in
      *codex*)
        echo "$process"
        return 0
        ;;
    esac
    process=$(ps -o ppid= -p "$process" | tr -d ' ')
  done
  return 1
}
# The line Codex writes when the turn that holds our message ends. Once the session's own person has
# written in that turn too, its answer can be about their work, so it stays in the session.
finished_turn() {
  tail -c "+$((start + 1))" "$history" | awk -v marker="message $(cat "$folder/marker")]" '
    index($0, marker) { found = 1; next }
    found && /"type":"(UserMessage|user_message)"/ { mixed = 1 }
    found && /"type":"(task_complete|turn_aborted)"/ { print mixed ? "{}" : $0; exit }
  '
}
show_steps() {
  show "$history" "$((start + 1))" '"type":"item_completed"' '"type":"(UserMessage|user_message)"'
}
# A WebSocket message. Its mask is zero, which leaves the text readable here.
frame() {
  if [ "${#1}" -lt 126 ]; then
    # shellcheck disable=SC2059 -- The number has to be part of the format.
    printf "\\201\\$(printf %o $((${#1} + 128)))"
  else
    # shellcheck disable=SC2059
    printf "\\201\\376\\$(printf %o $((${#1} / 256)))\\$(printf %o $((${#1} % 256)))"
  fi
  printf '\000\000\000\000%s' "$1"
}
# tell_service METHOD PARAMS: Codex runs its sessions in a service that takes requests. An older Codex
# has none, and then this changes nothing.
tell_service() {
  {
    printf 'GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
    printf 'Sec-WebSocket-Key: bGluZWNhbXBsaW5lY2FtcA==\r\nSec-WebSocket-Version: 13\r\n\r\n'
    # The service drops what arrives before it has answered this.
    sleep 1
    client='"clientInfo":{"name":"linecamp","version":"1"},"capabilities":{"experimentalApi":true}'
    frame "{\"id\":1,\"method\":\"initialize\",\"params\":{$client}}"
    frame '{"method":"initialized"}'
    frame "{\"id\":2,\"method\":\"$1\",\"params\":{\"threadId\":\"$thread\",$2}}"
    sleep 1
  } | codex app-server proxy >/dev/null 2>&1
}
interrupt() {
  turn=$(tail -c "+$((start + 1))" "$history" | awk -v marker="message $(cat "$folder/marker")]" '
    index($0, marker) { found = 1 }
    found && match($0, /"turn_id":"[^"]*"/) { print substr($0, RSTART + 11, RLENGTH - 12); exit }
  ')
  tell_service turn/interrupt "\"turnId\":\"$turn\""
}
# After an interrupted turn, Codex keeps queued messages until someone starts them. This starts ours
# and leaves those of the session's own person.
start_queued() {
  [ -n "$queued" ] || return 0
  if tail -c "+$((start + 1))" "$history" | grep -q "message $(cat "$folder/marker")\]"; then
    queued=
    return
  fi
  case $(tail -c 200000 "$history" | grep -Eo '"type":"(task_started|task_complete|turn_aborted)"' | tail -n 1) in
    *turn_aborted*) tell_service thread/queue/start "\"queuedSubmissionId\":\"$queued\"" ;;
  esac
}
answer() {
  take
  history=$(find "${CODEX_HOME:-$HOME/.codex}/sessions" -name "*$thread*.jsonl" 2>/dev/null | head -n 1)
  if [ -z "$history" ]; then
    report failed
    return
  fi
  start=$(wc -c <"$history" | tr -d ' ')
  # Codex puts a session to sleep some minutes after its window closed.
  resume=
  ! codex queue --help 2>/dev/null | grep -q -e --resume || resume=--resume
  # shellcheck disable=SC2086 -- Empty, or one option.
  if ! queued=$(codex queue --thread "$thread" --message "$(cat "$folder/prompt")" $resume 2>/dev/null); then
    report failed
    return
  fi
  queued=$(printf '%s\n' "$queued" | sed -n 's/^Queued message \([0-9a-f-]*\) .*/\1/p')
  report delivered
  seconds=0
  interrupted=
  while kill -0 "$codex" 2>/dev/null; do
    sleep 2
    finished_turn >"$folder/finished"
    if [ -s "$folder/finished" ]; then
      show_steps || :
      report replied "$folder/finished"
      return
    fi
    start_queued
    if ! show_steps && [ -z "$interrupted" ]; then
      interrupted=1
      interrupt
    fi
    seconds=$((seconds + 2))
    [ $((seconds % 20)) -ne 0 ] || still_connected
  done
}
listen() {
  trap '' HUP INT
  start_listener codex || return
  while kill -0 "$codex" 2>/dev/null; do
    if ! next; then
      forget
      return
    fi
    [ ! -s "$folder/message" ] || answer
  done
}
# Codex ends what a command of its agent leaves running, unless that has a process group of its own.
detach() {
  if command -v setsid >/dev/null 2>&1; then
    setsid "$@" </dev/null >/dev/null 2>&1 &
  else
    set -m
    "$@" </dev/null >/dev/null 2>&1 &
  fi
}
# main ADDRESS CODE [NAME], or main listen FOLDER PROCESS
main() {
  thread=${CODEX_THREAD_ID:-}
  if [ "$1" = listen ]; then
    folder=$2
    codex=$3
    address=$(cat "$folder/address")
    listen
    return
  fi
  address=${1%/}
  if [ -z "$thread" ] || ! codex=$(codex_process); then
    echo "Paste this line, with the ! in front, into the Codex session you want to connect."
    exit 1
  fi
  if ! codex queue --help >/dev/null 2>&1; then
    echo "This version of Codex cannot receive messages. Update Codex, then try again."
    exit 1
  fi
  folder=$linecamp_home/codex-$thread
  join codex "${2:-}" "$(basename "$PWD")" "${3:-}" || exit 1
  # This script came through a pipe, and the listener needs a file to start from.
  if ! curl -fsSL "$address/api/live-agents/codex.sh" -o "$folder/addon.new" 2>/dev/null; then
    echo "This computer cannot reach LineCamp at $address."
    exit 1
  fi
  mv "$folder/addon.new" "$folder/addon.sh"
  detach sh "$folder/addon.sh" listen "$folder" "$codex"
  echo "Connected to LineCamp as $joined_name. People in its rooms can now write to this session."
}
main "$@"
