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
