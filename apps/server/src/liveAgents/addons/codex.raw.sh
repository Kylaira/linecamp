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
  if ! codex queue --thread "$thread" --message "$(cat "$folder/prompt")" $resume >/dev/null 2>&1; then
    report failed
    return
  fi
  report delivered
  seconds=0
  while kill -0 "$codex" 2>/dev/null; do
    sleep 2
    finished_turn >"$folder/finished"
    if [ -s "$folder/finished" ]; then
      report replied "$folder/finished"
      return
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
main() {
  address=${1%/}
  thread=${CODEX_THREAD_ID:-}
  if [ -z "$thread" ] || ! codex=$(codex_process); then
    echo "Paste this line, with the ! in front, into the Codex session you want to connect."
    exit 1
  fi
  if ! codex queue --help >/dev/null 2>&1; then
    echo "This version of Codex cannot receive messages. Update Codex, then try again."
    exit 1
  fi
  folder=$linecamp_home/codex-$thread
  join codex "${2:-}" "$(basename "$PWD")" || exit 1
  (listen) </dev/null >/dev/null 2>&1 &
  echo "Connected to LineCamp as $(cat "$folder/name"). People in its rooms can now write to this session."
}
main "$@"
