import type { Command } from "../../../server/commands.ts";

/** What is typed after a `/` that opens the message, or null: a command stands first, and its menu closes at the first space (1.0.0 item 10). */
export function typedCommand(text: string): string | null {
  return /^\/([\w:.-]*)$/.exec(text)?.[1].toLowerCase() ?? null;
}

/** The commands that fit what is typed: names that begin with it, then other names it opens (`/title` finds rename), then names that hold it. */
export function matching(commands: readonly Command[], typed: string): Command[] {
  const rank = (c: Command) => {
    const name = c.name.toLowerCase();
    if (name.startsWith(typed)) return 0;
    if (c.aliases.some((a) => a.toLowerCase().startsWith(typed))) return 1;
    return name.includes(typed) ? 2 : 3;
  };
  return commands.map((c) => ({ c, r: rank(c) })).filter((x) => x.r < 3).sort((a, b) => a.r - b.r).map((x) => x.c);
}
