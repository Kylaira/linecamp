# A person runs this in the session of an agent, by typing ! and pasting a LineCamp invite there. It
# connects that session to the room and adds the LineCamp add-on to the agent's tool. In Antigravity
# the agent runs it.
fail() {
  echo "$1"
  exit 1
}
# Most tools tell the commands run in them which session they belong to.
session_of() {
  case $1 in
    claude) echo "${CLAUDE_CODE_SESSION_ID:-}" ;;
    codex) echo "${CODEX_THREAD_ID:-}" ;;
    antigravity) echo "${ANTIGRAVITY_CONVERSATION_ID:-}" ;;
    opencode) echo "${OPENCODE_SESSION_ID:-}" ;;
    pi) echo "${PI_SESSION_ID:-${LINECAMP_PI_SESSION:-}}" ;;
  esac
}
# A tool that was started from another tool's session also has the other's variables, so the
# nearest tool above this process counts. Fills $tool and $process.
find_tool() {
  process=$$
  while [ "${process:-1}" -gt 1 ]; do
    command=$(ps -o comm= -p "$process" 2>/dev/null)
    case ${command##*/} in
      *claude*) tool=claude ;;
      *codex*) tool=codex ;;
      agy) tool=antigravity ;;
      *opencode*) tool=opencode ;;
      pi) tool=pi ;;
      node* | bun | MainThread) tool=${PI_CODING_AGENT:+pi} ;;
      *) tool= ;;
    esac
    case $tool in
      # These do not name the session to a command that a person runs.
      antigravity | opencode | pi) return 0 ;;
    esac
    [ -z "$tool" ] || [ -z "$(session_of "$tool")" ] || return 0
    process=$(ps -o ppid= -p "$process" 2>/dev/null | tr -d ' ')
  done
  for tool in claude codex antigravity opencode pi; do
    [ -z "$(session_of "$tool")" ] || return 0
  done
  return 1
}
# Pi and OpenCode keep their connections in files of their own.
find_connected() {
  sum=$(printf %s "$session" | { sha256sum 2>/dev/null || shasum -a 256; } | cut -c 1-32)
  saved=$linecamp_home/$tool-$sum.json
  if [ -f "$saved" ] && grep -Fq "\"address\":\"$address\"" "$saved"; then
    connected=$folder.connected
    mkdir -p "$linecamp_home"
    # The file has no line end, and some versions of sed then leave it out as well.
    printf 'authorization: Bearer %s\n' \
      "$(sed -n 's/.*"token":"\([A-Za-z0-9_-]*\)".*/\1/p' "$saved")" >"$connected"
  fi
}
# run FILE [arguments]: runs a script from the server.
run() {
  script=$(curl -fsSL "$address/api/live-agents/$1") || return 1
  shift
  sh -c "$script" linecamp "$@"
}
# What a new agent is called: the folder it works in, such as "Shop" for ~/shop.
folder_name() {
  [ "$PWD" = / ] || basename "$PWD" | awk '{ print toupper(substr($0, 1, 1)) substr($0, 2) }'
}
# Waits for the add-on to take the folder over, which it does as soon as it is loaded.
taken() {
  seconds=0
  while [ -d "$folder" ]; do
    [ "$seconds" -lt 8 ] || return 1
    sleep 1
    seconds=$((seconds + 1))
  done
}
install() {
  run install.sh "$address" "$tool" >/dev/null ||
    fail "The LineCamp add-on for this tool could not be installed, so messages from the room cannot arrive here yet. Run the line again."
}
# OpenCode only tells its add-on which session a command ran in, and only once the command has ended.
# So this hands the invite over, and the add-on joins.
hand_over() {
  folder=$linecamp_home/opencode-$$
  mkdir -p "$folder.new"
  status=$(send check-invite "$folder.new/answer" --data-urlencode "code=$1")
  if [ "$status" != 200 ]; then
    [ "$status" != 000 ] || echo "This computer cannot reach LineCamp at $address." >"$folder.new/answer"
    answer=$(cat "$folder.new/answer")
    rm -rf "$folder.new"
    fail "$answer"
  fi
  rm "$folder.new/answer"
  install
  printf %s "$address" >"$folder.new/address"
  printf %s "$1" >"$folder.new/code"
  printf %s "$name" >"$folder.new/name"
  pwd -P | tr -d '\n' >"$folder.new/directory"
  mv "$folder.new" "$folder"
  if ! taken; then
    rm -rf "$folder"
    fail "One step is left: close OpenCode, open this session again, then paste the invite once more."
  fi
  echo "This session is joining the LineCamp room. Its name shows up there in a moment."
  # OpenCode keeps the ! that the invite starts with, which turns this into a success.
  exit 1
}
accept() {
  address=${1:-}
  address=${address%/}
  name=${3:-$(folder_name)}
  find_tool ||
    fail "Run this inside your agent: open it in Claude Code, Codex, Antigravity, OpenCode or Pi, type ! and paste the invite there."
  session=$(session_of "$tool")
  if [ "$tool" = antigravity ] && [ -z "$session" ]; then
    echo "One step is left: Antigravity only tells its agent which conversation this is. Send the agent this message, without a ! in front:"
    echo
    quoted_name=$(printf %s "${3:-}" | sed "s/'/'\\\\''/g")
    fail "Please run this command, so you can answer in my LineCamp room: curl -fsSL '$address/api/live-agents/invite.sh' | sh -s -- '$address' '${2:-}'${3:+ '$quoted_name'}"
  fi
  if [ "$tool" = codex ] || [ "$tool" = antigravity ]; then
    run "$tool.sh" "$address" "${2:-}" "$name"
    exit
  fi
  if [ "$tool" = opencode ] && [ -z "$session" ]; then
    hand_over "${2:-}"
    exit
  fi
  # Until its add-on is loaded, a Pi session is known by its process.
  session=${session:-$process}
  case $session in
    *[!A-Za-z0-9_-]*) fail "LineCamp cannot connect a session with this name. Open a new session and paste the invite there." ;;
  esac
  folder=$linecamp_home/$tool-$session
  [ "$tool" = claude ] || find_connected
  join "$tool" "${2:-}" "$(basename "$PWD")" "$name"
  joined=$?
  rm -f "$folder.connected"
  [ "$joined" = 0 ] || exit 1
  [ -n "$kept" ] || touch "$folder/invited"
  install
  echo "This session is now in the LineCamp room as $joined_name."
  if [ "$tool" = claude ]; then
    echo "Messages from the room arrive here by themselves. If they don't, type /reload-plugins."
  elif taken; then
    echo "Messages from the room arrive here by themselves."
  elif [ "$tool" = pi ]; then
    echo "One step is left: type /reload here."
  else
    echo "One step is left: close OpenCode and open this session again."
  fi
}
accept "$@"
