/**
 * The agents a room message names in full after an `@`. "@Nova Two" is not a message to Nova, so
 * only the longest name that fits counts.
 */
export function namedAgents(
  text: string,
  agents: readonly { readonly id: string; readonly name: string }[],
  /** What may stand before the `@`, as a pattern that ends right after it. */
  at: RegExp = /(?<=^|\s)@/g,
): readonly { readonly id: string; readonly index: number }[] {
  return [...text.matchAll(at)].flatMap(({ index }) => {
    const named = agents.filter((agent) => {
      const end = index + 1 + agent.name.length;
      return (
        text.slice(index + 1, end).toLocaleLowerCase() === agent.name.toLocaleLowerCase() &&
        !/^[\p{L}\p{N}_-]/u.test(text.slice(end))
      );
    });
    const longest = Math.max(...named.map((agent) => agent.name.length));
    return named
      .filter((agent) => agent.name.length === longest)
      .map((agent) => ({ id: agent.id, index }));
  });
}

/**
 * Code and quotes show what something looks like. They are not addressed to anyone. Each pattern only
 * takes a run of ` or ~ as a whole. Trying its parts as well takes seconds in a long run.
 */
const withoutExamples = (markdown: string) =>
  markdown
    .replaceAll(
      /^ {0,3}(`{3,}(?!`)|~{3,}(?!~))[^\n]*\n[\s\S]*?(?:^ {0,3}\1[`~]*[ \t]*$|$(?![\s\S]))/gm,
      " ",
    )
    .replaceAll(/(?<!`)(`+)(?!`)[^`]+\1(?!`)/g, " ")
    .replaceAll(/^ {0,3}>.*$/gm, " ");

/** The agents an agent asks for something in its own Markdown answer, in the order it names them. */
export const agentsAskedIn = (
  markdown: string,
  agents: readonly { readonly id: string; readonly name: string }[],
) => [
  ...new Set(
    namedAgents(withoutExamples(markdown), agents, /(?<=^|[\s*_([{"'])@/g).map(({ id }) => id),
  ),
];
