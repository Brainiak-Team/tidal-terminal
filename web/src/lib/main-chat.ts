import type { HeaderProject, SidebarChat } from "./api.ts";

/** A top-level project's main chat: the oldest one not archived. It has no name of its own on screen, only the project's. */
export function mainChat(project: string, chats: SidebarChat[], projects: HeaderProject[]): SidebarChat | null {
  if (projects.find((p) => p.name === project)?.parent) return null;
  return chats.filter((c) => c.project === project && !c.archived).sort((a, b) => a.createdAt - b.createdAt)[0] ?? null;
}
