/**
 * 1.0.0 item 4: sending commits Mainiak's outstanding edits first, so the agent reads what he just wrote. A project chat
 * commits that project only; a standing chat commits every project the agent is switched on for. A failure never holds a
 * message back: it is kept as a notice until a later commit of the same project succeeds.
 */
export interface CommitOnSendDeps {
  /** The projects a chat stands for; empty when it is neither a project chat nor a standing chat. */
  projectsOf: (chat: string) => string[];
  commit: (projects: string[]) => string[];
  /** The committed edits go out to the agents' copies. */
  copyOut: (files: string[]) => Promise<void>;
  behind: () => Record<string, "working" | "failed">;
  onError?: (err: unknown) => void;
  /** The notices changed: open pages load them again. */
  onChange?: () => void;
}

export interface Behind { agents: Record<string, "working" | "failed">; projects: string[] }

export class CommitOnSend {
  private readonly deps: CommitOnSendDeps;
  private readonly failed = new Set<string>();

  constructor(deps: CommitOnSendDeps) { this.deps = deps; }

  /** Runs before a message leaves. Never throws. */
  async before(chat: string): Promise<void> {
    let projects: string[] = [];
    try {
      projects = this.deps.projectsOf(chat);
      if (!projects.length) return;
      const files = this.deps.commit(projects);
      this.mark(projects, false);
      if (files.length) await this.deps.copyOut(files);
    } catch (err) {
      this.deps.onError?.(err);
      this.mark(projects, true);
    }
  }

  /** The five-minute commit went through: nothing is outstanding any more. */
  committed(): void { this.mark([...this.failed], false); }

  view(): Behind { return { agents: this.deps.behind(), projects: [...this.failed] }; }

  private mark(projects: string[], failed: boolean): void {
    const before = this.failed.size;
    for (const p of projects) if (failed) this.failed.add(p); else this.failed.delete(p);
    if (this.failed.size !== before) this.deps.onChange?.();
  }
}
