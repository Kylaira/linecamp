# linecamp-live-agent
# Downloaded from a LineCamp server. Connects an agent session that is already open to LineCamp
# rooms. It only makes outgoing requests to that server.
umask 077
linecamp_home=${XDG_CONFIG_HOME:-$HOME/.config}/linecamp/live
connected=

# send PATH OUTPUT [curl options]: prints the HTTP status, or 000 when the server is unreachable.
send() {
  send_path=$1
  send_output=$2
  shift 2
  # shellcheck disable=SC2086 -- Empty, or exec.
  ${replace_shell:-} curl -sS --max-time 45 -o "$send_output" -w '%{http_code}' -H 'accept: text/plain' "$@" \
    "$address/api/live-agents/$send_path" 2>/dev/null
}
# The header file keeps the token out of the process list.
send_as_agent() {
  agent_path=$1
  agent_output=$2
  shift 2
  send "$agent_path" "$agent_output" -H "@$folder/token" "$@"
}
# join TOOL CODE SESSION-LABEL [NAME]: fills $folder, or prints why not and fails. $connected is a
# file with the session's current token. An invite leaves such a connection as it is, and sets $kept.
join() {
  kept=
  if [ -f "$folder/token" ] && [ "$(cat "$folder/address")" = "$address" ]; then
    connected=$folder/token
  fi
  case $address in
    http://* | https://*) ;;
    *)
      echo "Copy the whole line from LineCamp: open a room, choose Add agent, then Connect a running agent."
      return 1
      ;;
  esac
  mkdir -p "$folder.new"
  status=$(send join "$folder.new/answer" --data-urlencode "code=$2" --data-urlencode "tool=$1" \
    --data-urlencode "host=$(hostname 2>/dev/null || uname -n)" --data-urlencode "session=$3" \
    ${4:+--data-urlencode "name=$4"} ${connected:+-H "@$connected"})
  # Another service at this address, such as a network's sign-in page, also answers 200.
  [ "$status" != 200 ] || sed -n 1p "$folder.new/answer" | grep -Eq '^[A-Za-z0-9_-]{20,}$' || status=000
  if [ "$status" != 200 ]; then
    if [ "$status" = 000 ]; then
      echo "This computer cannot reach LineCamp at $address."
    else
      cat "$folder.new/answer"
      echo
    fi
    rm -rf "$folder.new"
    return 1
  fi
  printf 'authorization: Bearer %s\n' "$(sed -n 1p "$folder.new/answer")" >"$folder.new/token"
  sed -n 2p "$folder.new/answer" >"$folder.new/name"
  joined_name=$(cat "$folder.new/name")
  if [ -n "${connected:-}" ] && cmp -s "$connected" "$folder.new/token"; then
    kept=1
    rm -rf "$folder.new"
    return 0
  fi
  printf '%s\n' "$address" >"$folder.new/address"
  rm "$folder.new/answer"
  stop_listener
  rm -rf "$folder"
  mv "$folder.new" "$folder"
}
# A process number is used again after a restart, so a saved one also holds when its process started.
# identity NUMBER: prints both. The start stays empty where neither /proc nor ps can tell.
identity() {
  if [ -r "/proc/$1/stat" ]; then
    # The name, which can hold spaces, ends at the last bracket.
    echo "$1 $(sed 's/.*) //' "/proc/$1/stat" | cut -d ' ' -f 20)"
  else
    echo "$1 $(LC_ALL=C TZ=UTC ps -o lstart= -p "$1" 2>/dev/null)"
  fi
}
# same_process SAVED: the process that identity described is still running. Sets $process.
same_process() {
  process=${1%% *}
  kill -0 "$process" 2>/dev/null || return 1
  case $1 in
    *' '*) [ "$(identity "$process")" = "$1" ] ;;
    # An older add-on saved the number alone.
    *) : ;;
  esac
}
# The listener's process number is a link, because only one process can create a link. Two listeners
# would take two messages at once and mix up their answers.
# start_listener NAME: fails when another process with this connection is already listening.
start_listener() {
  # "$$" is not the number of a process started with "&".
  sh -c 'echo "$PPID"' >"$folder/process.$1"
  read -r listener <"$folder/process.$1"
  rm "$folder/process.$1"
  listener=$(identity "$listener")
  until ln -s "$listener" "$folder/listener" 2>/dev/null; do
    [ -d "$folder" ] || return 1
    ! same_process "$(readlink "$folder/listener" 2>/dev/null)" || return 1
    rm -f "$folder/listener"
  done
  # A request left behind could still receive a message that nobody would answer.
  trap '[ -z "$request" ] || kill "$request" 2>/dev/null; exit 0' TERM
}
is_listener() {
  [ "$(readlink "$folder/listener" 2>/dev/null)" = "$listener" ]
}
stop_listener() {
  ! same_process "$(readlink "$folder/listener" 2>/dev/null)" || kill "$process" 2>/dev/null
  rm -f "$folder/listener"
}
# A tool whose session can end without this process ending replaces this.
session_alive() {
  :
}
# With this file, "curl -K" lets the agent read its rooms and write there, and the token stays out of
# what it types.
save_room_file() {
  {
    printf 'url = "%s/api/live-agents/room"\nheader = "%s"\n' "$address" "$(cat "$folder/token")"
    printf 'header = "accept: text/plain"\nrequest = "POST"\nsilent\nshow-error\nmax-time = 45\n'
  } >"$folder/room"
}
# next: waits for a message. Fails when LineCamp no longer accepts this agent, or this process is no
# longer its listener.
next() {
  wait_time=1
  [ -f "$folder/room" ] || save_room_file
  while is_listener; do
    if ! session_alive; then
      : >"$folder/message"
      return 0
    fi
    (replace_shell=exec && send_as_agent poll "$folder/message" --data-urlencode "roomFile=$folder/room") >"$folder/status" &
    request=$!
    identity "$request" >"$folder/request"
    wait "$request"
    # Its number can belong to another process by the time this listener is stopped.
    request=
    rm -f "$folder/request"
    status=$(cat "$folder/status" 2>/dev/null)
    case $status in
      200)
        if [ ! -s "$folder/message" ]; then
          # LineCamp waits before it answers with nothing. Another service here may not.
          sleep 1
          return 0
        fi
        # Only LineCamp starts a message this way. Anything else is another service at this address.
        if sed -n 2p "$folder/message" | grep -q '^\[LineCamp .*, message [0-9a-f]*\]$'; then
          return 0
        fi
        ;;
      401) return 1 ;;
    esac
    if [ -f "$folder/busy" ]; then
      : >"$folder/message"
      return 0
    fi
    sleep "$wait_time"
    [ "$wait_time" -ge 60 ] || wait_time=$((wait_time * 2))
  done
  return 1
}
# Forgets a connection that LineCamp ended.
forget() {
  ! is_listener || rm -rf "$folder"
}
still_connected() {
  send_as_agent poll /dev/null --data busy=1 >/dev/null
}
# report STATUS [FILE]: FILE is the tool's own record of the finished answer.
report() {
  for wait_time in 1 2 4 8 16 32 60 60 60 60; do
    if [ -n "${2:-}" ]; then
      status=$(send_as_agent report /dev/null --data-urlencode "id@$folder/working" \
        --data "status=$1" --data-urlencode "event@$2")
    else
      status=$(send_as_agent report /dev/null --data-urlencode "id@$folder/working" --data "status=$1")
    fi
    case $status in
      2* | 4*) return 0 ;;
    esac
    sleep "$wait_time"
  done
}
# In awk, takes what the agent only thought out of a line, because that never leaves its session. Claude
# Code's signature holds the thought too, encrypted. Quotes inside a text have a \ in front, so text
# that only looks like this stays.
without_thoughts='gsub(/"(thinking|signature)":"([^"\\]|\\.)*"/, "\"thinking\":\"\"")
  gsub(/"type":"redacted_thinking","data":"[^"]*"/, "\"type\":\"redacted_thinking\"")'
# show LOG START LINES PERSON: sends the agent's new steps, copied from the tool's own session file.
# START is a byte before our message, and LINES matches the lines with steps. Once the session's own
# person has written, which PERSON matches, nothing after that leaves the session.
# Fails when someone stopped this work in LineCamp.
show() {
  steps=$folder/steps.$$
  while :; do
    # The tool may still be writing the last line.
    complete=$(tail -c "+$2" "$1" 2>/dev/null | wc -l)
    # The first line stays empty, because curl leaves out an empty file.
    # A form writes one character as up to three, and LineCamp takes up to a megabyte.
    progress=$(tail -c "+$2" "$1" 2>/dev/null | LC_ALL=C awk -v marker="message $(cat "$folder/marker")]" \
      -v complete="$complete" -v shown="$(cat "$folder/shown" 2>/dev/null)" -v lines="$3" -v person="$4" \
      -v steps="$steps" '
      BEGIN { print "" >steps }
      NR > complete + 0 { exit }
      /"type":"queue-operation"/ { next }
      index($0, marker) {
        found = 1
        if (/"type":"queued_command"/) { mixed = 1; exit }
        next
      }
      !found { next }
      $0 ~ person { mixed = 1; exit }
      # The second is where Codex writes down a thought.
      NR <= shown + 0 || $0 !~ lines || /"type":"Reasoning"/ || length($0) > 300000 { next }
      { '"$without_thoughts"' }
      { size += length($0); if (size > 300000 || ++count > 25) exit; print >steps; last = NR }
      END { print last + 0, mixed + 0 }
    ')
    if [ "${progress#* }" = 1 ] && [ "${progress% *}" = 0 ]; then
      rm -f "$steps"
      return 0
    fi
    status=$(send_as_agent activity "$steps.answer" --data-urlencode "id@$folder/working" \
      --data-urlencode "log@$steps")
    read -r answer <"$steps.answer" || answer=
    rm -f "$steps" "$steps.answer"
    case $status in
      200) ;;
      # Disconnect ends the work too.
      401) answer=stop ;;
      4*) answer= ;;
      *)
        # LineCamp may have restarted and forgotten the earlier steps.
        rm -f "$folder/shown"
        return 0
        ;;
    esac
    [ "$answer" != stop ] || [ "${progress#* }" = 1 ] || return 1
    [ "${progress% *}" != 0 ] || return 0
    echo "${progress% *}" >"$folder/shown"
  done
}
# take: keeps the message just received as the one being worked on.
take() {
  head -n 1 "$folder/message" | tr -d '\n' >"$folder/working"
  tail -n +2 "$folder/message" >"$folder/prompt"
  # Every message names itself, so its answer is not mixed up with other work in the session.
  rm -f "$folder/shown"
  sed -n '1s/.*, message \([0-9a-f]*\)\]$/\1/p' "$folder/prompt" >"$folder/marker"
}
# Codex and Antigravity let another process write to an open session, so nothing is installed in them.
# What follows leaves a listener behind that runs as long as the tool does.
# process_above NAME: the number of the nearest program with this name that started this script.
process_above() {
  process=$$
  while [ "${process:-1}" -gt 1 ]; do
    command=$(ps -o comm= -p "$process")
    case ${command##*/} in
      *"$1"*)
        echo "$process"
        return 0
        ;;
    esac
    process=$(ps -o ppid= -p "$process" | tr -d ' ')
  done
  return 1
}
session_open() {
  kill -0 "$tool_process" 2>/dev/null
}
# These tools end what a command of their agent leaves running, unless that has a process group of its
# own.
detach() {
  if command -v setsid >/dev/null 2>&1; then
    setsid "$@" </dev/null >/dev/null 2>&1 &
  else
    set -m
    "$@" </dev/null >/dev/null 2>&1 &
  fi
}
# leave_listener TOOL: this script came through a pipe, and the listener needs a file to start from.
leave_listener() {
  if ! curl -fsSL "$address/api/live-agents/$1.sh" -o "$folder/addon.new" 2>/dev/null; then
    echo "This computer cannot reach LineCamp at $address."
    exit 1
  fi
  # An invite keeps the connection. Its listener may still run an older add-on, or belong to a tool
  # that was closed since and is about to end with it.
  tool=$(identity "$tool_process")
  if ! cmp -s "$folder/addon.new" "$folder/addon.sh" ||
    [ "$(cat "$folder/tool" 2>/dev/null)" != "$tool" ]; then
    stop_listener
  fi
  echo "$tool" >"$folder/tool"
  mv "$folder/addon.new" "$folder/addon.sh"
  detach sh "$folder/addon.sh" listen "$folder" "$tool_process"
}
# listen TOOL FOLDER PROCESS: the add-on's "answer" works on one message.
listen() {
  folder=$2
  tool_process=$3
  address=$(cat "$folder/address")
  trap '' HUP INT
  start_listener "$1" || return
  while session_open; do
    if ! next; then
      forget
      return
    fi
    [ ! -s "$folder/message" ] || answer
  done
}
