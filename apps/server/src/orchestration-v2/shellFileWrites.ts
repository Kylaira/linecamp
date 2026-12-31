/** A file a shell command plainly writes, as the command names it. */
export interface ShellFileWrite {
  /** Absolute, or relative to where the command started. */
  readonly path: string;
  readonly inPlace: boolean;
}

interface Word {
  readonly text: string;
  /** False when the shell would expand it, so the text is not what the command saw. */
  readonly literal: boolean;
}

const SHELL = /^(?:.*\/)?(?:ba|z|da)?sh$/u;
const SHELL_COMMAND_FLAG = /^-[a-z]*c$/u;
const ASSIGNMENT = /^[A-Za-z_]\w*\+?=/u;
const LEADING_WORDS = new Set(["do", "then", "else", "elif", "if", "while", "until", "!", "sudo"]);
const SED_IN_PLACE = /^(?:-[nErsz]*i|--in-place)/u;
const SED_SCRIPT_FLAG = /^(?:-[nErsz]*[ef]$|--expression|--file)/u;
const DUPLICATED_DESCRIPTOR = /^(?:\d+|-)$/u;
const EXPANDED = new Set(["*", "?", "[", "{", "~"]);

/**
 * The files a POSIX shell command writes with `>`, `>>`, `tee` or `sed -i`. Reads only what the
 * text shows: a name the shell expands is left out, and so is anything a script it runs writes.
 */
export function shellFileWrites(command: string): {
  readonly writes: ReadonlyArray<ShellFileWrite>;
  /** Where `cd` left the shell: empty when it stayed, null when the text does not tell. */
  readonly folder: string | null;
} {
  const writes: ShellFileWrite[] = [];
  // Where `cd` has gone since the start; null once that cannot be told.
  let folder: string | null = "";
  const outerFolders: Array<string | null> = [];
  let words: Word[] = [];
  let targets: Word[] = [];
  const heredocs: Array<{ readonly end: string; readonly indented: boolean }> = [];
  let index = 0;

  const add = (word: Word, inPlace: boolean) => {
    if (!word.literal || word.text === "") return;
    if (word.text.startsWith("/")) writes.push({ path: word.text, inPlace });
    else if (folder !== null) {
      writes.push({ path: folder === "" ? word.text : `${folder}/${word.text}`, inPlace });
    }
  };

  const skipSubstitution = (open: string, close: string) => {
    let depth = 0;
    for (; index < command.length; index += 1) {
      const char = command[index];
      if (char === "\\") index += 1;
      else if (char === "'") {
        const end = command.indexOf("'", index + 1);
        if (end === -1) break;
        index = end;
      } else if (char === open) depth += 1;
      else if (char === close && (depth -= 1) === 0) {
        index += 1;
        return;
      }
    }
    index = command.length;
  };

  const expansion = () => {
    if (command[index] === "`") {
      const end = command.indexOf("`", index + 1);
      index = end === -1 ? command.length : end + 1;
      return;
    }
    index += 1;
    if (command[index] === "(") skipSubstitution("(", ")");
    else if (command[index] === "{") skipSubstitution("{", "}");
  };

  const readWord = (): Word | null => {
    let text = "";
    let literal = true;
    let found = false;
    while (index < command.length) {
      const char = command[index]!;
      if (/[\s;&|<>()]/u.test(char)) break;
      found = true;
      if (char === "\\") {
        if (command[index + 1] !== "\n") text += command[index + 1] ?? "";
        index += 2;
      } else if (char === "'") {
        const end = command.indexOf("'", index + 1);
        const stop = end === -1 ? command.length : end;
        text += command.slice(index + 1, stop);
        index = stop + 1;
      } else if (char === '"') {
        index += 1;
        while (index < command.length && command[index] !== '"') {
          const quoted = command[index]!;
          if (quoted === "\\" && /["\\$`\n]/u.test(command[index + 1] ?? "")) {
            if (command[index + 1] !== "\n") text += command[index + 1];
            index += 2;
          } else if (quoted === "$" || quoted === "`") {
            literal = false;
            expansion();
          } else {
            text += quoted;
            index += 1;
          }
        }
        index += 1;
      } else if (char === "$" || char === "`") {
        literal = false;
        expansion();
      } else {
        if (EXPANDED.has(char)) literal = false;
        text += char;
        index += 1;
      }
    }
    return found ? { text, literal } : null;
  };

  const skipBlanks = () => {
    while (/[^\S\n]/u.test(command[index] ?? "")) index += 1;
  };

  const endCommand = () => {
    let start = 0;
    while (
      start < words.length &&
      (LEADING_WORDS.has(words[start]!.text) || ASSIGNMENT.test(words[start]!.text))
    ) {
      start += 1;
    }
    const [program, ...args] = words.slice(start);
    const name = program?.literal ? program.text : "";
    // `[[ a > b ]]` compares.
    if (program?.text !== "[[") for (const target of targets) add(target, false);
    if (name === "cd") {
      const [to] = args;
      if (args.length !== 1 || !to!.literal || to!.text === "-") folder = null;
      else if (to!.text.startsWith("/")) folder = to!.text;
      else if (folder !== null) folder = folder === "" ? to!.text : `${folder}/${to!.text}`;
    } else if (name === "pushd" || name === "popd") {
      folder = null;
    } else if (name === "tee") {
      for (const arg of args) if (!arg.text.startsWith("-")) add(arg, false);
    } else if (name === "sed" && args.some((arg) => SED_IN_PLACE.test(arg.text))) {
      let scriptSeen = false;
      for (let at = 0; at < args.length; at += 1) {
        const arg = args[at]!;
        if (SED_SCRIPT_FLAG.test(arg.text)) {
          scriptSeen = true;
          if (!arg.text.includes("=")) at += 1;
        } else if (arg.text.startsWith("-") || arg.text === "") continue;
        else if (scriptSeen) add(arg, true);
        else scriptSeen = true;
      }
    } else if (SHELL.test(name) && SHELL_COMMAND_FLAG.test(args[0]?.text ?? "")) {
      // Some agents report every command wrapped in a shell of its own.
      const script = args[1];
      if (script?.literal) {
        for (const write of shellFileWrites(script.text).writes) {
          add({ text: write.path, literal: true }, write.inPlace);
        }
      }
    }
    words = [];
    targets = [];
  };

  while (index < command.length) {
    skipBlanks();
    const char = command[index];
    if (char === undefined) break;
    if (char === "\n") {
      endCommand();
      index += 1;
      for (const { end, indented } of heredocs.splice(0)) {
        while (index < command.length) {
          const lineEnd = command.indexOf("\n", index);
          const stop = lineEnd === -1 ? command.length : lineEnd;
          const line = command.slice(index, stop);
          index = stop + 1;
          if ((indented ? line.replace(/^\t+/u, "") : line) === end) break;
        }
      }
    } else if (char === "#") {
      const end = command.indexOf("\n", index);
      index = end === -1 ? command.length : end;
    } else if (command.startsWith("((", index) && words.length === 0) {
      skipSubstitution("(", ")");
    } else if (char === "(") {
      endCommand();
      outerFolders.push(folder);
      index += 1;
    } else if (char === ")") {
      endCommand();
      if (outerFolders.length > 0) folder = outerFolders.pop()!;
      index += 1;
    } else if (command.startsWith("<<<", index)) {
      index += 3;
      skipBlanks();
      readWord();
    } else if (command.startsWith("<<", index)) {
      const indented = command[index + 2] === "-";
      index += indented ? 3 : 2;
      skipBlanks();
      const end = readWord();
      if (end !== null) heredocs.push({ end: end.text, indented });
    } else if (char === "<") {
      // `<(…)` is a word of its own; a plain `<` only reads.
      index += 1;
      if (command[index] === "(") skipSubstitution("(", ")");
      else if (command[index] === "&") index += 1;
      else if (command[index] !== ">") {
        skipBlanks();
        readWord();
      }
    } else if (char === ">" || command.startsWith("&>", index)) {
      index += char === "&" ? 2 : 1;
      if (command[index] === ">" || command[index] === "|") index += 1;
      if (command[index] === "(") {
        skipSubstitution("(", ")");
        continue;
      }
      const duplicates = command[index] === "&";
      if (duplicates) index += 1;
      skipBlanks();
      const target = readWord();
      if (target !== null && !(duplicates && DUPLICATED_DESCRIPTOR.test(target.text))) {
        targets.push(target);
      }
    } else if (char === ";" || char === "&" || char === "|") {
      endCommand();
      index += 1;
    } else {
      const start = index;
      const word = readWord();
      if (word === null) {
        index += 1;
        continue;
      }
      // `2>errors.log`: a number that touches the arrow names what is redirected.
      if (/^\d+$/u.test(command.slice(start, index)) && command[index] === ">") {
        if (word.text === "1") continue;
        index += command[index + 1] === ">" ? 2 : 1;
        if (command[index] === "&") index += 1;
        skipBlanks();
        readWord();
        continue;
      }
      words.push(word);
    }
  }
  endCommand();
  return { writes, folder };
}
