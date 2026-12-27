# Antigravity gives every command of its agent a sender for messages to that agent's conversation. The
# listener keeps that sender, in its memory only, and reads the answers in the conversation's own log.
sent_to_agent() {
  "$ANTIGRAVITY_AGENTAPI_EXE" agentapi send-message "$conversation" "$1" >/dev/null 2>&1
}
# A message that arrives during a turn becomes part of it, so ours waits until the last turn is over.
# A turn that was interrupted before its first word leaves no line, so silence has to do then. A
# command can be silent for much longer, but its own line shows that it runs.
turn_over() {
  # Antigravity may still be writing the last line.
  [ -z "$(tail -c 1 "$history")" ] || return 1
  case $(tail -n 1 "$history") in
    *'"status":"CANCELED"'*) return 0 ;;
    *',"tool_calls":'*) return 1 ;;
    *'"type":"PLANNER_RESPONSE"'*) return 0 ;;
  esac
  [ -n "$(find "$history" -mmin +10)" ]
}
# The line with the answer to our message, or {} when there is none to give. Once the session's own
# person has written, also just before our message arrived, the answer can be about their work.
# A command that takes long goes on in the background: the turn ends with "I'll reply once it finishes",
# and its result starts another one. So the answer is the last line once no such command is left. One
# that says nothing for half an hour, and one that is meant to keep running, are not waited for.
finished_turn() {
  over=
  ! turn_over || over=1
  enough=$interrupted
  [ -z "$(find "$history" -mmin +30)" ] || enough=1
  tail -c "+$((start + 1))" "$history" | awk -v marker="message $(cat "$folder/marker")]" \
    -v over="$over" -v enough="$enough" '
    /"source":"USER_EXPLICIT"/ { mixed = 1 }
    index($0, marker) { found = 1 }
    !found { next }
    mixed || /"status":"CANCELED"/ { answer = "{}"; left = 0; exit }
    { answer = "" }
    /"type":"PLANNER_RESPONSE"/ && !/,"tool_calls":/ {
      '"$without_thoughts"'
      answer = $0
    }
    /,"tool_calls":/ { stays = /"IsDaemon":true/ }
    /"status":"RUNNING"/ && !stays && match($0, /\/task-[0-9]+/) {
      running[substr($0, RSTART, RLENGTH)] = 1
      left++
    }
    /"source":"SYSTEM"/ && / finished with result/ {
      for (task in running) if (index($0, task "\\\"")) { delete running[task]; left-- }
    }
    END {
      if (answer != "" && (!left || enough)) print answer
      else if (found && answer == "" && over) print "{}"
    }
  '
}
# Fails when someone stopped this work in LineCamp.
show_steps() {
  ! tail -c "+$((start + 1))" "$history" | awk -v marker="message $(cat "$folder/marker")]" '
    index($0, marker) { exit }
    /"source":"USER_EXPLICIT"/ { print; exit }
  ' | grep -q . || return 0
  show "$history" "$((start + 1))" '"source":"MODEL"' '"source":"USER_EXPLICIT"'
}
answer() {
  take
  report delivered
  start=$(wc -c <"$history" | tr -d ' ')
  seconds=0
  sent=
  interrupted=
  while session_open; do
    if [ -z "$sent" ] && turn_over; then
      start=$(wc -c <"$history" | tr -d ' ')
      if ! sent_to_agent "$(cat "$folder/prompt")"; then
        report failed
        return
      fi
      sent=1
    fi
    sleep 2
    if [ -n "$sent" ]; then
      finished_turn >"$folder/finished"
      if [ -s "$folder/finished" ]; then
        show_steps || :
        report replied "$folder/finished"
        return
      fi
    fi
    if ! show_steps && [ -z "$interrupted" ]; then
      interrupted=1
      if [ -z "$sent" ]; then
        report failed
        return
      fi
      # Nothing outside the session can end a turn, but its agent reads this after the current step.
      sent_to_agent "[LineCamp] Someone pressed Stop for message $(cat "$folder/marker"). Stop working on it now: end the commands you left running for it, use no other tools, and answer only \"Stopped.\""
    fi
    seconds=$((seconds + 2))
    [ $((seconds % 20)) -ne 0 ] || still_connected
  done
}
# main ADDRESS CODE [NAME], or main listen FOLDER PROCESS
main() {
  conversation=${ANTIGRAVITY_CONVERSATION_ID:-}
  history=${ANTIGRAVITY_APP_DATA_DIR:-$HOME/.gemini/antigravity-cli}/brain/$conversation/.system_generated/logs/transcript_full.jsonl
  if [ "$1" = listen ]; then
    listen antigravity "$2" "$3"
    return
  fi
  address=${1%/}
  if [ -z "$conversation" ] || ! tool_process=$(process_above agy); then
    echo "Send this line to the agent you want to connect, as a message in its open Antigravity CLI session."
    exit 1
  fi
  if [ ! -x "${ANTIGRAVITY_AGENTAPI_EXE:-}" ] || [ ! -f "$history" ]; then
    echo "This version of Antigravity cannot receive messages. Update Antigravity, then try again."
    exit 1
  fi
  folder=$linecamp_home/antigravity-$conversation
  join antigravity "${2:-}" "$(basename "$PWD")" "${3:-}" || exit 1
  leave_listener antigravity
  echo "Connected to LineCamp as $joined_name. People in its rooms can now write to this session."
}
main "$@"
