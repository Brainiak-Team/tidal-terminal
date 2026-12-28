/** 1.0.0 item 4: which copies are behind, as the server says, and the line a chat shows about it. */
export interface Behind { agents: Record<string, "working" | "failed">; projects: string[] }

/** `projects`: the ones this chat stands for (a project chat's own, or all the agent is switched on for). */
export function behindText(b: Behind | null, agent: string, projects: string[]): string | null {
  if (!b) return null;
  const stuck = projects.filter((p) => b.projects.includes(p));
  if (stuck.length) return `Your latest edits in ${stuck.join(", ")} could not be saved to its history, so ${agent}'s copy may be behind. Messages still go out.`;
  if (b.agents[agent] === "failed") return `${agent}'s copy of its projects may be behind: the last update did not go through. Tidal tries again on its own.`;
  if (b.agents[agent] === "working") return `${agent} is working. Your latest edits reach its copy when this turn ends.`;
  return null;
}
