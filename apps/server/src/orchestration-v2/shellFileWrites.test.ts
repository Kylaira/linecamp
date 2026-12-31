import { expect, it } from "vite-plus/test";

import { shellFileWrites } from "./shellFileWrites.ts";

const paths = (command: string) => shellFileWrites(command).writes.map((write) => write.path);

it.each<[string, string[]]>([
  ["cat > a.ts <<'EOF'\nif (a > b) {}\necho hi > no.ts\nEOF\necho x >> b.ts", ["a.ts", "b.ts"]],
  ["cat > a.ts <<-EOF && echo done > b.ts\n\tx > no.ts\n\tEOF\n", ["a.ts", "b.ts"]],
  [`/bin/bash -lc "cd tools && cat > stats.py <<'PY'\nprint(\\"a > b\\")\nPY"`, ["tools/stats.py"]],
  [`bash -lc 'echo '"'"'x'"'"' > "my file.txt"'`, ["my file.txt"]],
  [
    "cd /srv/app; sed -i 's/a > b/c/' x.ts y.ts; cd ../lib && echo > z",
    ["/srv/app/x.ts", "/srv/app/y.ts", "/srv/app/../lib/z"],
  ],
  ["sed -i '' -e 's/a/b/' x.ts", ["x.ts"]],
  ["sed -n 's/a/b/p' x.ts", []],
  ["(cd sub && echo 1 > in.txt); echo 2 > out.txt", ["sub/in.txt", "out.txt"]],
  ["npm test 2>&1 | tee -a run.log | tail", ["run.log"]],
  ["npm test > run.log 2>&1", ["run.log"]],
  ["npm test 2> errors.log 1>out.log; ls &>all.log; echo >&2", ["out.log", "all.log"]],
  // What the shell fills in is not known here.
  ['echo > "$DIR/a"; echo > *.ts; echo > ~/b; cd "$DIR"; echo > c; echo > /d', ["/d"]],
  ["echo $(cat a > b) \"$(echo 'x' > c)\" 'a > b' # > d", []],
  ["[[ $a > b ]] && ((a > 3)) && diff <(ls > e) f", []],
  ["for f in 1 2; do echo 1 > list.txt; done", ["list.txt"]],
])("%s", (command, expected) => {
  expect(paths(command)).toEqual(expected);
});
