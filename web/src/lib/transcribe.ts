import { api, ApiError } from "./api.ts";
import { draftNotes, draftText } from "./outbox.ts";

/**
 * 1.0.0 item 22: a recording on its way to becoming text, one per chat (`draft`). It goes on when the chat is left:
 * the text then waits in that chat's box. Until the text is there, the recording stays on this device.
 */
export type Transcript = { text: string } | { error: string };
interface Job { stop: AbortController; since: number; id?: string }

const jobs = new Map<string, Job>();
const ears = new Map<string, (r: Transcript) => void>();
const failed = new Map<string, string>();
const ASK_MS = 1000;
/** The phone may lose its connection for a while; the server goes on without it. */
const LOST_MS = 60_000;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The transcript goes after what the box holds already. */
export const joined = (before: string, transcript: string): string => (before.trim() ? `${before}${/\s$/.test(before) ? "" : " "}${transcript}` : transcript);

async function ask(job: Job, note: Blob): Promise<string> {
  const { id } = await api.transcribe(note, job.stop.signal);
  job.id = id;
  if (job.stop.signal.aborted) return "";
  let heard = Date.now();
  for (;;) {
    await wait(ASK_MS);
    if (job.stop.signal.aborted) return "";
    try {
      const r = await api.transcript(id);
      heard = Date.now();
      if (r.state === "done") return r.text ?? "";
      if (r.state === "failed") throw new Error(r.error ?? "transcription failed");
    } catch (e) {
      const lost = !(e instanceof Error) || e instanceof TypeError || (e instanceof ApiError && e.status >= 500);
      if (!lost || Date.now() - heard > LOST_MS) throw e;
    }
  }
}

export const transcripts = {
  /** When the chat's note went off to be transcribed, or null. */
  since: (draft: string): number | null => jobs.get(draft)?.since ?? null,

  start(draft: string, note: Promise<Blob>): void {
    if (jobs.has(draft)) return;
    const job: Job = { stop: new AbortController(), since: Date.now() };
    jobs.set(draft, job);
    failed.delete(draft);
    note.then((n) => { if (!n.size) throw new Error("nothing was recorded"); return ask(job, n); }).then(
      (text): Transcript => ({ text }),
      (e): Transcript => ({ error: e instanceof TypeError ? "Tidal cannot be reached" : (e as Error).message }),
    ).then((r) => {
      if (job.id) api.dropTranscript(job.id).catch(() => {});
      if (jobs.get(draft) !== job) return;
      jobs.delete(draft);
      const ear = ears.get(draft);
      if (ear) return ear(r);
      if ("error" in r) return void failed.set(draft, r.error);
      draftText.set(draft, joined(draftText.get(draft), r.text));
      draftNotes.remove(draft).catch(() => {});
    });
  },

  /** The note was sent or discarded instead. */
  cancel(draft: string): void {
    const job = jobs.get(draft);
    if (!job) return;
    jobs.delete(draft);
    job.stop.abort();
  },

  /** The open chat hears its result; a failure that came while it was closed is told now. */
  listen(draft: string, ear: (r: Transcript) => void): () => void {
    ears.set(draft, ear);
    const error = failed.get(draft);
    if (error) { failed.delete(draft); ear({ error }); }
    return () => { if (ears.get(draft) === ear) ears.delete(draft); };
  },
};

let on: Promise<boolean> | null = null;
/** Whether this Tidal can transcribe; asked once per page. */
export const canTranscribe = (): Promise<boolean> => (on ??= api.health().then((h) => h.transcription, () => { on = null; return false; }));
