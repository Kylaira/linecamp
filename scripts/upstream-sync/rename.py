"""Turns upstream's names into LineCamp's across a checkout of the upstream project.

  python3 -I rename.py REPO --report   list clashes and what would change
  python3 -I rename.py REPO --apply    rewrite files and move paths

sync.sh runs this on the old and the new upstream commit, so a merge only clashes where
LineCamp really differs. Change a rule here and the same change has to be made by hand in
the files LineCamp already has. See docs/operations/05_upstream-sync.md.
"""
import collections, os, re, subprocess, sys

REPO, MODE = sys.argv[1], sys.argv[2]
KEEP = re.compile(r"^(\.repos/|LICENSE$|TRADEMARK\.md$|third-party-licenses/)|/Vendor/|^apps/[^/]+/deps/")
CREDIT = re.compile(r"^(README|AGENTS|CHANGELOG|CONTRIBUTING|SECURITY)\.md$|^\.github/|^docs/user/(faq|README|install|telemetry|desktop)\.md$|^docs/README\.md$|metainfo\.xml$")
UP = r"https?://github\.com/pingdotgg/t3code[^\s)\"'`>]*"

SIMPLE = [  # order matters
    (r"PingDotGG(?=[/\\]+T3)", "Kylaira"), (r"pingdotgg(?!/audio)", "kylaira"),
    (r"Pingdotgg/T3code", "Kylaira/Linecamp"), (r"T3Tools", "Kylaira"), (r"T3 Tools", "Kylaira"), (r"@t3tools", "@linecamp"),
    (r"(?<![\w.])([a-z]+\.)?t3tools\.com", r"\1linecamp.invalid"), (r"t3tools", "kylaira"),
    (r"t3dotgg", "maintainer"),
    (r"(?<![\w])((?:[a-z0-9-]+\.)*)t3\.codes", r"\1linecamp.invalid"),
    (r"(?<![\w])((?:[a-z0-9-]+\.)*)t3\.chat\b", r"\1chat.linecamp.invalid"),
    (r"T3_CHAT_THEME", "ORCHID_THEME"), (r"t3-chat\b", "orchid"),
    (r"T3\(\?:CODE\)\?_", "LINECAMP_"),  # a pattern for the names of environment variables, not a sentence
    (r"T3[ -]?Code", "LineCamp"), (r"t3[-_]?code", "linecamp"), (r"t3Code", "lineCamp"), (r"T3_?CODE", "LINECAMP"),
    (r"RCTT3", "RCTLC"),
    (r"apps\.apple\.com/app/id6787819824", "apps.apple.com/app/id0"),  # upstream's store listing
]
SIMPLE = [(re.compile(a), b) for a, b in SIMPLE]
# Left as they are: hashes, long encoded runs, upstream's package versions, and the release tags
# of pingdotgg/audio.cpp (t3-2026.12.19), which read aloud downloads by name.
RUN = re.compile(r"sha\d+-[A-Za-z0-9+/=]+|[A-Za-z0-9+/=_-]{90,}|[\w.@+-]*\d+\.\d+\.\d+-t3\.\d+[\w.-]*|\bt3-20\d\d\.\d\d\.\d\d")
UPPER = re.compile(r"(?<![A-Z0-9])T3(?![0-9])")
LOWER = re.compile(r"(?<![A-Za-z0-9])(?<!(?<!\\)\\)t3(?![0-9])")
ESC = re.compile(r"(\\[nrt]|%2F|\x1b\[[0-9;]*m|\[[0-9;]+m)([tT]3)(?![0-9])")

def upper(m):
    s, i = m.string, m.end(); nxt = s[i:i + 1]; prev = s[m.start() - 1:m.start()]
    if nxt.islower(): return m[0]
    if nxt == "_": return "LINECAMP"
    if prev == "_" and s[max(0, m.start() - 2):m.start() - 1].isupper(): return "LINECAMP"
    if (nxt.isalpha() and nxt.isascii()) or (prev.isalpha() and prev.isascii()): return "LC"
    return "LineCamp"

def lower(m):
    s, i = m.string, m.end(); rest = s[i:i + 12]; nxt = rest[:1]
    if nxt == "_" or (nxt.isalpha() and nxt.isascii()): return "lc"
    if nxt == "-" and re.match(r"-[A-Za-z0-9$`{%\\]", rest): return "lc"
    if nxt == ".":
        if re.match(r"\.(json|schema\.json|exe|cmd|ps1|service|ico)\b", rest, re.I): return "linecamp"
        if re.match(r"\.[A-Za-z$]", rest): return "lc"
    return "linecamp"

def words(t):
    for r, b in SIMPLE: t = r.sub(b, t)
    t = ESC.sub(lambda m: m[1] + "\x01" + m[2], t)
    return LOWER.sub(lower, UPPER.sub(upper, t)).replace("\x01", "")

# Places where t3 means "the third one", as in t1, t2, t3.
THIRD = {
    "apps/mobile-nitro/src/features/shortcuts/appShortcuts.test.ts": r'"t3"',
    "apps/mobile/src/features/threads/use-composer-command-menu.select.test.tsx": r'threadShell\("t3"',
    "apps/server/src/orchestration-v2/BackgroundCompaction.test.ts": r'turn\("t3"',
    "packages/shared/src/composerContextReferences.test.ts": r'threadId === "t3"|"env-2", "t3"',
    "apps/server/src/provider/DocumentText.test.ts": r'name="T3"',
    "apps/web/src/components/files/FilePreviewPanel.test.ts": r'name="T3"',
}

# A variable or property called t3 becomes lc, so `t3` and `t3.open` stay the same thing.
NAMED = re.compile(r"\b(?:const|let) t3\b|\{[^{}\"'`]*(?<![\w.])t3\b[^{}\"'`]*\}\s*(?::|\)|=>|=)|(?<![\w\"'-])t3\??: ")
VAR = re.compile(r"(?<![\w/\-\\@:~$])t3(?=\s*[,})\];]|\??:\s|\s*(?:=|=>|[!=]==?)\s|\.\w|\[|\()")
LITERAL = re.compile(r"\"(?:\\.|[^\"\\])*\"|'(?:\\.|[^'\\])*'|`(?:\\.|\$\{[^}]*\}|[^`\\])*`")
def variables(line):
    if re.match(r"\s*(//|\*|/\*)", line): return line
    text = []
    for m in LITERAL.finditer(line):
        code = [c.span() for c in re.finditer(r"\$\{[^}]*\}", m[0])] if m[0][0] == "`" else []
        text.append((m.start(), m.end(), [(m.start() + x, m.start() + y) for x, y in code]))
    def inside(i): return any(x <= i < y and not any(c <= i < d for c, d in code) for x, y, code in text)
    return VAR.sub(lambda m: m[0] if inside(m.start()) else "lc", line)

def convert(path, text):
    if path.startswith("patches/@cursor__sdk"):  # minified code of theirs; only our own added names
        return "\n".join(l.replace("__t3", "__lc") if l.startswith("+") else l for l in text.split("\n"))
    held = []
    third = THIRD.get(path)
    if third is None and re.search(r"\bconst t3 =|, t3\] = \[", text) and re.search(r"\bt1\b", text): third = r"(?<![\w\"'`/.@~-])t3(?![\w/\"'`-])"
    def hold(m): held.append(m[0]); return f"\x02{len(held) - 1}\x02"
    credit = bool(CREDIT.search(path)); out = []
    named = path.endswith((".ts", ".tsx", ".mjs", ".js")) and NAMED.search(text)
    for line in text.split("\n"):
        if third: line = re.sub(third, hold, line)
        elif named: line = variables(line)
        if credit: line = re.sub(rf"\[T3 Code\]\({UP}\)|{UP}|T3 Code|T3 Connect|T3 Tools(?:, Inc\.)?", hold, line)
        elif re.match(r"\s*(//|\*|/\*|#|<!--|\{/\*)", line): line = re.sub(UP, hold, line)
        if "t3" in line or "T3" in line or "pingdotgg" in line.lower():
            line = words(RUN.sub(lambda m: m[0] if not re.match(r"sha\d+-", m[0]) and "-t3." not in m[0] and re.search("t3code|t3tools", m[0], re.I) or not re.match(r"sha\d+-", m[0]) and "-t3." not in m[0] and m[0].count("-") + m[0].count("_") + m[0].count("/") > 5 else hold(m), line))
        out.append(line)
    text = "\n".join(out)
    while "\x02" in text: text = re.sub("\x02(\\d+)\x02", lambda m: held[int(m[1])], text)
    return text

files = [f for f in subprocess.run(["git", "ls-files", "-z"], cwd=REPO, capture_output=True, text=True, check=True).stdout.split("\0") if f]
odd = {}
changed, moves, seen = {}, {}, collections.defaultdict(collections.Counter)
TOKEN = re.compile(r"[A-Za-z0-9_$][A-Za-z0-9_$-]*")
for f in files:
    p = os.path.join(REPO, f)
    if not f.startswith((".repos/", "third-party-licenses/")) and "/deps/" not in f:
        head, sep, tail = f.partition("/Vendor/"); n = words(head) + sep + tail
        if n != f: moves[f] = n
    if KEEP.search(f) or os.path.islink(p): continue
    raw = open(p, "rb").read()
    if b"\0" in raw[:8192]: continue
    try: old = raw.decode()
    except UnicodeDecodeError: print("not utf-8:", f); continue
    new = convert(f, old)
    if new != old: changed[f] = new
    if MODE == "--report":
        for t in set(TOKEN.findall(old)):
            seen[words(t)][t] += 1
        for a, b in zip(old.split("\n"), new.split("\n")):
            if a != b:
                for x in re.findall(r"[A-Za-z0-9+/=_-]*[a-z0-9+/]T3[A-Za-z0-9+/=_-]*|[A-Za-z0-9+/=_-]*[+/=_]t3[A-Za-z0-9+/=_-]*", a):
                    if x not in b: odd[x] = f
print(len(changed), "files to rewrite,", len(moves), "paths to move")
targets = collections.Counter(moves.values()); have = set(files) - set(moves)
for f, n in moves.items():
    if targets[n] > 1 or n in have: print("PATH CLASH", f, "->", n)
if MODE == "--report":
    for new, olds in sorted(seen.items(), key=lambda x: -sum(x[1].values())):
        if len(olds) > 1: print("CLASH", new, dict(olds))
    for x, f in sorted(odd.items()): print("ODD", x, "->", words(x), f)
if MODE == "--apply":
    for f, t in changed.items():
        with open(os.path.join(REPO, f), "wb") as h: h.write(t.encode())
    for f, n in moves.items():
        os.makedirs(os.path.dirname(os.path.join(REPO, n)) or REPO, exist_ok=True)
        os.rename(os.path.join(REPO, f), os.path.join(REPO, n))
