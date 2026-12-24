# linecamp-live-agent
# Downloaded from a LineCamp server. Connects an agent session that is already open to LineCamp
# rooms. It only makes outgoing requests to that server.
umask 077
linecamp_home=${XDG_CONFIG_HOME:-$HOME/.config}/linecamp/live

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
# join TOOL CODE SESSION-LABEL: fills $folder, or prints why not and fails.
join() {
  case $address in
    http://* | https://*) ;;
    *)
      echo "Copy the whole line from LineCamp: open a room, choose Add agent, then Connect a running agent."
      return 1
      ;;
  esac
  mkdir -p "$folder.new"
  status=$(send join "$folder.new/answer" --data-urlencode "code=$2" --data-urlencode "tool=$1" \
    --data-urlencode "host=$(hostname 2>/dev/null || uname -n)" --data-urlencode "session=$3")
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
  printf '%s\n' "$address" >"$folder.new/address"
  rm "$folder.new/answer"
  stop_listener
  rm -rf "$folder"
  mv "$folder.new" "$folder"
}
# The listener's process number is a link, because only one process can create a link. Two listeners
# would take two messages at once and mix up their answers.
# start_listener NAME: fails when another process with this connection is already listening.
start_listener() {
  # "$$" is not the number of a process started with "&".
  sh -c 'echo "$PPID"' >"$folder/process.$1"
  read -r listener <"$folder/process.$1"
  rm "$folder/process.$1"
  until ln -s "$listener" "$folder/listener" 2>/dev/null; do
    [ -d "$folder" ] || return 1
    ! kill -0 "$(readlink "$folder/listener")" 2>/dev/null || return 1
    rm -f "$folder/listener"
  done
  # A request left behind could still receive a message that nobody would answer.
  trap 'kill "$request" 2>/dev/null; exit 0' TERM
}
is_listener() {
  [ "$(readlink "$folder/listener" 2>/dev/null)" = "$listener" ]
}
stop_listener() {
  kill "$(readlink "$folder/listener")" 2>/dev/null
  rm -f "$folder/listener"
}
# next: waits for a message. Fails when LineCamp no longer accepts this agent, or this process is no
# longer its listener.
next() {
  wait_time=1
  while is_listener; do
    (replace_shell=exec && send_as_agent poll "$folder/message" -X POST) >"$folder/status" &
    request=$!
    echo "$request" >"$folder/request"
    wait "$request"
    status=$(cat "$folder/status" 2>/dev/null)
    case $status in
      200) return 0 ;;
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
# take: keeps the message just received as the one being worked on.
take() {
  head -n 1 "$folder/message" | tr -d '\n' >"$folder/working"
  tail -n +2 "$folder/message" >"$folder/prompt"
  # Every message names itself, so its answer is not mixed up with other work in the session.
  sed -n '1s/.*, message \([0-9a-f]*\)\]$/\1/p' "$folder/prompt" >"$folder/marker"
}
