"""Give strings their translations back after `vp run -r i18n:generate`.

  python3 -I scripts/upstream-sync/keep-translations.py    (in the repo, before staging the catalogs)

A string's key is a hash of its English text. Upstream's catalogs carry the hash of upstream's
wording, so where the rename changed a sentence, generating drops the translated entry and adds
the sentence again in English under a new key. This moves each translation from the dropped key,
as git has it staged, to the new key with the same English text.
"""
import collections, glob, json, os, subprocess

def staged(path):
    r = subprocess.run(["git", "show", f":{path}"], capture_output=True)
    return json.loads(r.stdout) if r.returncode == 0 else {}

for en_path in sorted(glob.glob("apps/*/src/i18n/translations/en.json")):
    folder = os.path.dirname(en_path)
    new, old = json.load(open(en_path)), staged(en_path)
    dropped = collections.defaultdict(list)
    for key, text in old.items():
        if key not in new: dropped[json.dumps(text, sort_keys=True)].append(key)
    moved = {}
    for key, text in new.items():
        candidates = [] if key in old else dropped.get(json.dumps(text, sort_keys=True), [])
        if candidates: moved[key] = candidates.pop(0) if len(candidates) > 1 else candidates[0]
    carried = 0
    for path in sorted(glob.glob(folder + "/*.json")):
        if path == en_path: continue
        catalog, before = json.load(open(path)), staged(path)
        for key, old_key in moved.items():
            if old_key in before and catalog.get(key) == new[key] and before[old_key] != new[key]:
                catalog[key] = before[old_key]; carried += 1
        with open(path, "w") as f: f.write(json.dumps(catalog, ensure_ascii=False, indent=2) + "\n")
    print(f"{folder}: {len(moved)} strings changed key, {carried} translations carried over")
