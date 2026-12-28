import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import * as http from "node:http";
import * as https from "node:https";

/** The most the transcription service takes (item 22). */
export const TRANSCRIBE_LIMIT = 50 * 1024 * 1024;
/** Long enough for a full note behind another one in the service's own line. */
const PATIENCE_MS = 20 * 60_000;
/** A finished transcript waits this long for the page to fetch it, in memory only. */
const KEEP_MS = 10 * 60_000;
const MAX_WAITING = 4;

export interface TranscriptView { state: "waiting" | "working" | "done" | "failed"; text?: string; error?: string }
interface Job { view: TranscriptView; stop?: () => void; dropped?: boolean }

/** The service's own words never reach the page: they could name the machine it runs on. */
const failure = (status: number): string =>
  status === 401 ? "the transcription service refused Tidal's token"
  : status === 413 ? "the recording is too large to transcribe"
  : status === 400 ? "the recording could not be read"
  : `the transcription service failed (${status})`;

/** What a browser records in, as the service names it. */
export function audioFormat(type: string): string {
  const t = type.toLowerCase();
  if (t.includes("mp4") || t.includes("aac")) return "m4a";
  if (t.includes("ogg")) return "ogg";
  return "webm";
}

/**
 * 1.0.0 item 22: voice into text. A long note takes minutes, more than a phone keeps one request open, so the page
 * hands the audio over, gets an id and asks for the result. One note at a time. Neither audio nor text is written to disk.
 */
export class Transcriber {
  private readonly jobs = new Map<string, Job>();
  private line: Promise<void> = Promise.resolve();
  private readonly url: string;
  private readonly tokenFile: string;
  private readonly keepMs: number;
  constructor(url: string, tokenFile: string, keepMs = KEEP_MS) { this.url = url; this.tokenFile = tokenFile; this.keepMs = keepMs; }

  /** The id to ask for, or null while too many wait. */
  start(audio: Buffer, format: string): string | null {
    if ([...this.jobs.values()].filter((j) => j.view.state === "waiting" || j.view.state === "working").length > MAX_WAITING) return null;
    const id = randomUUID(), job: Job = { view: { state: "waiting" } };
    this.jobs.set(id, job);
    this.line = this.line.then(async () => {
      if (job.dropped) return;
      job.view = { state: "working" };
      try { job.view = { state: "done", text: await this.ask(audio, format, job) }; }
      catch (e) { job.view = { state: "failed", error: (e as Error).message }; }
      setTimeout(() => this.jobs.delete(id), this.keepMs).unref();
    });
    return id;
  }

  view(id: string): TranscriptView | null { return this.jobs.get(id)?.view ?? null; }

  /** The page has the result, or no longer wants it. */
  drop(id: string): void {
    const job = this.jobs.get(id);
    if (!job) return;
    job.dropped = true;
    job.stop?.();
    this.jobs.delete(id);
  }

  close(): void { for (const id of [...this.jobs.keys()]) this.drop(id); }

  private ask(audio: Buffer, format: string, job: Job): Promise<string> {
    return new Promise((resolve, reject) => {
      let token: string;
      try { token = readFileSync(this.tokenFile, "utf8").trim(); } catch { token = ""; }
      if (!token) return reject(new Error("the transcription token could not be read"));
      const url = new URL(this.url);
      // node:http, not fetch: fetch gives up after five minutes without an answer.
      const req = (url.protocol === "https:" ? https : http).request(url, {
        method: "POST", agent: false,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/octet-stream", "content-length": audio.length, "x-audio-format": format },
      }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("error", () => reject(new Error("the transcription service broke off")));
        res.on("end", () => {
          if (res.statusCode !== 200) return reject(new Error(failure(res.statusCode ?? 0)));
          try {
            const text = (JSON.parse(Buffer.concat(chunks).toString("utf8")) as { text?: unknown }).text;
            if (typeof text !== "string") throw new Error("no text");
            if (!text.trim()) return reject(new Error("no words were heard"));
            resolve(text.trim());
          } catch { reject(new Error("the transcription service gave no text")); }
        });
      });
      job.stop = () => req.destroy();
      const patience = setTimeout(() => { reject(new Error("the transcription service took too long")); req.destroy(); }, PATIENCE_MS);
      patience.unref();
      req.on("close", () => clearTimeout(patience));
      req.on("error", () => reject(new Error("the transcription service cannot be reached")));
      req.end(audio);
    });
  }
}
