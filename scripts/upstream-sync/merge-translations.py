"""Settle clashes in translation files by merging them one string at a time.

  python3 -I merge-translations.py    (in the repo, during a merge started by sync.sh)

A string is kept when either side added it and dropped when one side removed it and the other
left it alone. Where both sides changed the same string, LineCamp's wins. `vp run i18n:generate`
afterwards drops what the code no longer uses and puts the strings in their final order.
"""
import json, subprocess

def stage(n, path):
    r = subprocess.run(["git", "show", f":{n}:{path}"], capture_output=True)
    return json.loads(r.stdout) if r.returncode == 0 else {}

unmerged = subprocess.run(["git", "diff", "--name-only", "--diff-filter=U"], capture_output=True, text=True, check=True).stdout.split("\n")
for path in unmerged:
    if "/i18n/translations/" not in path or not path.endswith(".json"): continue
    base, ours, theirs = stage(1, path), stage(2, path), stage(3, path)
    out = {}; both = 0
    for key in [*theirs, *(k for k in ours if k not in theirs)]:
        o, t, b = ours.get(key), theirs.get(key), base.get(key)
        if o == t or t == b: value = o
        elif o == b: value = t
        else: value = o; both += 1
        if value is not None: out[key] = value
    with open(path, "w") as f: f.write(json.dumps(out, ensure_ascii=False, indent=2) + "\n")
    subprocess.run(["git", "add", "--", path], check=True)
    print(f"{path}: {len(out)} strings, {both} changed on both sides (kept LineCamp's)")
