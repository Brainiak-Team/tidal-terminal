/** Where a project's panel lives (0.5.0): one markdown file per slot in `<project>/panel/`. */
export const PANEL_DIR = "panel";

export function validSlotFile(file: string): boolean {
  return file.length <= 124 && /\.md$/i.test(file) && !/[/\\\u0000-\u001f]/.test(file) && !file.startsWith(".");
}

/** The slot file a repo path names in this project, or null: `<project>/panel/<name>.md`, no deeper. */
export function slotFile(project: { path: string }, path: string): string | null {
  const prefix = `${project.path}/${PANEL_DIR}/`;
  if (!path.startsWith(prefix)) return null;
  const file = path.slice(prefix.length);
  return validSlotFile(file) ? file : null;
}

/**
 * Standing chats have a panel too (PRD D69). Its slots live in `_standing/<agent>/panel/` in the projects repo, reach that
 * agent only, and are handled as a project of their own. The ":" keeps the name apart from every real project's.
 */
export const STANDING_DIR = "_standing";
const STANDING = "standing:";
export const isStanding = (name: string): boolean => name.startsWith(STANDING);
/** What a person reads for it. */
export const projectLabel = (name: string): string => (isStanding(name) ? `${name.slice(STANDING.length)}'s standing chat` : name);
export const standingName = (agent: string): string => STANDING + agent;
export function standingProject(agent: string): { name: string; created: string; path: string } {
  return { name: standingName(agent), created: "", path: `${STANDING_DIR}/${agent}` };
}
