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
# tell_service METHOD PARAMS [DECISION]: Codex runs its sessions in a service that takes requests. An
# older Codex has none, and then this changes nothing. What the service says is left in "heard".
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
    if [ -n "${3:-}" ]; then
      # Each client gets its own number for the same question.
      number=$(questions | grep -F "$item" | sed -n '1s/.*requestApproval","id":\([0-9]*\),.*/\1/p')
      [ -z "$number" ] || frame "{\"id\":$number,\"result\":{\"decision\":\"$3\"}}"
      sleep 1
    fi
  } | codex app-server proxy >"$folder/heard" 2>/dev/null
}
# The service's messages about work that started and about what its person has to answer, one per line.
# A quote inside a text has a \ in front, so no text can look like the start of a message.
heard() {
  LC_ALL=C tr -d '\000\r\n' <"$folder/heard" | LC_ALL=C sed 's/{"method":/\
{"method":/g' | LC_ALL=C grep -a -E "^\{\"method\":\"($1)\""
}
questions() {
  heard 'item/[A-Za-z]*/requestApproval|item/tool/requestUserInput|mcpServer/elicitation/request'
}
# Whether the turn that runs now is about our message alone.
is_ours() {
  tail -c "+$((start + 1))" "$history" | awk -v marker="message $(cat "$folder/marker")]" '
    index($0, marker) { found = 1; next }
    found && /"type":"(UserMessage|user_message)"/ { mixed = 1 }
    END { exit !(found && !mixed) }
  '
}
# A client that joins a session hears what Codex is asking its person there. So when the session goes
# quiet, this looks whether it waits for an answer, and lets people in LineCamp give it.
pass_on_question() {
  size=$(wc -c <"$history" | tr -d ' ')
  if [ -n "$asker" ]; then
    if [ "$size" != "$quiet_at" ]; then
      kill "$asker" 2>/dev/null
    elif kill -0 "$asker" 2>/dev/null; then
      return
    else
      case $(head -n 1 "$folder/decision" 2>/dev/null) in
        once | always) tell_service thread/resume '"excludeTurns":true' accept ;;
        deny) tell_service thread/resume '"excludeTurns":true' decline ;;
      esac
    fi
    asker=
    quiet=0
  fi
  if [ "$size" != "$quiet_at" ]; then
    quiet_at=$size
    quiet=0
    return
  fi
  quiet=$((quiet + 1))
  # A command can also just take long, so after the first looks this looks less often.
  [ "$quiet" -eq 1 ] || [ "$quiet" -eq 4 ] || [ $((quiet % 10)) -eq 0 ] || return
  is_ours || return
  tell_service thread/resume '"excludeTurns":true'
  questions | head -n 1 >"$folder/question"
  [ -s "$folder/question" ] || return
  item=$(sed -n 's/.*"itemId":"\([^"]*\)".*/\1/p' "$folder/question")
  {
    cat "$folder/question"
    [ -z "$item" ] || heard item/started | grep -F "$item" | head -n 1
  } | head -c 300000 >"$folder/asked"
  rm -f "$folder/decision"
  (replace_shell=exec && send_as_agent permission "$folder/decision" \
    --data-urlencode "id@$folder/working" --data-urlencode "codex@$folder/asked") >/dev/null &
  asker=$!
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
  asker=
  quiet=0
  quiet_at=
  while session_open; do
    sleep 2
    finished_turn >"$folder/finished"
    if [ -s "$folder/finished" ]; then
      [ -z "$asker" ] || kill "$asker" 2>/dev/null
      show_steps || :
      report replied "$folder/finished"
      return
    fi
    start_queued
    if ! show_steps && [ -z "$interrupted" ]; then
      interrupted=1
      interrupt
    fi
    [ -n "$interrupted" ] || pass_on_question
    seconds=$((seconds + 2))
    [ $((seconds % 20)) -ne 0 ] || still_connected
  done
}
# main ADDRESS CODE [NAME], or main listen FOLDER PROCESS
main() {
  thread=${CODEX_THREAD_ID:-}
  if [ "$1" = listen ]; then
    listen codex "$2" "$3"
    return
  fi
  address=${1%/}
  if [ -z "$thread" ] || ! tool_process=$(process_above codex); then
    echo "Paste this line, with the ! in front, into the Codex session you want to connect."
    exit 1
  fi
  if ! codex queue --help >/dev/null 2>&1; then
    echo "This version of Codex cannot receive messages. Update Codex, then try again."
    exit 1
  fi
  folder=$linecamp_home/codex-$thread
  join codex "${2:-}" "$(basename "$PWD")" "${3:-}" || exit 1
  leave_listener codex
  echo "Connected to LineCamp as $joined_name. People in its rooms can now write to this session."
}
main "$@"
