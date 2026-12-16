import { createHash } from "node:crypto";

/**
 * A copy of the club outside its database: after a change the whole state (the file "Download with PINs" gives)
 * is committed as `club.json` to a private GitHub repository, so a locked or lost database does not take the
 * backups with it (the daily snapshots live in that same database). The repository's history is the archive.
 * Enabled by `BACKUP_GITHUB_REPO` (owner/name) and `BACKUP_GITHUB_TOKEN` (a fine-grained token with
 * "Contents: Read and write" on that one repository); without both nothing is sent.
 *
 * The file holds the players' PIN hashes: the repository must stay private.
 */
export type OffsiteEnv = Record<string, string | undefined>;

export interface OffsiteTarget {
  /** "owner/name" */
  repo: string;
  token: string;
}

export const OFFSITE_FILE = "club.json";

const REPO_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const TOKEN_RE = /^[A-Za-z0-9_]{20,255}$/;

/** Where the copy goes, or null while it is off (a variable is missing or malformed). */
export function offsiteTarget(env: OffsiteEnv = process.env): OffsiteTarget | null {
  const repo = env.BACKUP_GITHUB_REPO?.trim() ?? "";
  const token = env.BACKUP_GITHUB_TOKEN?.trim() ?? "";
  return REPO_RE.test(repo) && TOKEN_RE.test(token) ? { repo, token } : null;
}

/** The id git gives a file with this content; GitHub reports the same for the stored file, so equal means unchanged. */
export function blobSha(content: string): string {
  const body = Buffer.from(content, "utf8");
  return createHash("sha1").update(`blob ${body.length}\0`).update(body).digest("hex");
}

function fileUrl(t: OffsiteTarget): string {
  return `https://api.github.com/repos/${t.repo}/contents/${OFFSITE_FILE}`;
}

function headers(t: OffsiteTarget): Record<string, string> {
  return {
    Authorization: `Bearer ${t.token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "club-backup",
    "Content-Type": "application/json",
  };
}

/** Asks for the stored file (its id is needed to replace it). Pure, so it can be tested without a network. */
export function offsiteLookup(t: OffsiteTarget): { url: string; init: RequestInit } {
  return { url: fileUrl(t), init: { method: "GET", headers: headers(t) } };
}

/** Writes the file; `sha` is the id of the one it replaces, none for the first copy. */
export function offsiteWrite(t: OffsiteTarget, content: string, message: string, sha?: string): { url: string; init: RequestInit } {
  const body = { message, content: Buffer.from(content, "utf8").toString("base64"), ...(sha ? { sha } : {}) };
  return { url: fileUrl(t), init: { method: "PUT", headers: headers(t), body: JSON.stringify(body) } };
}

export type OffsiteResult = { ok: true; changed: boolean } | { ok: false; error: string };

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Sends one copy. Never throws: the result says what happened, in words an admin can act on (the token itself is
 * never part of them). An unchanged file is not committed again. Someone else writing at the same moment makes
 * GitHub answer 409: the file is looked up once more and written again.
 */
export async function sendOffsite(t: OffsiteTarget, content: string, message: string, fetcher: Fetch = fetch): Promise<OffsiteResult> {
  try {
    const mine = blobSha(content);
    for (let attempt = 0; attempt < 2; attempt++) {
      const look = offsiteLookup(t);
      const found = await fetcher(look.url, { ...look.init, signal: AbortSignal.timeout(10000) });
      let sha: string | undefined;
      if (found.ok) {
        const info = (await found.json()) as { sha?: unknown };
        sha = typeof info.sha === "string" ? info.sha : undefined;
        if (sha === mine) return { ok: true, changed: false };
      } else if (found.status !== 404) {
        return { ok: false, error: explain(found.status) };
      }
      const write = offsiteWrite(t, content, message, sha);
      const res = await fetcher(write.url, { ...write.init, signal: AbortSignal.timeout(20000) });
      if (res.ok) return { ok: true, changed: true };
      if (res.status !== 409 || attempt === 1) return { ok: false, error: explain(res.status) };
    }
    return { ok: false, error: explain(409) };
  } catch (e) {
    return { ok: false, error: `GitHub could not be reached (${e instanceof Error ? e.name : "error"})` };
  }
}

function explain(status: number): string {
  if (status === 401) return "GitHub refused the token (401): it is wrong or has expired";
  if (status === 403) return "GitHub refused the write (403): the token needs Contents: Read and write on the repository";
  if (status === 404) return "GitHub does not find the repository (404): check BACKUP_GITHUB_REPO and that the token covers it";
  if (status === 409) return "GitHub reported a conflict twice (409): try again";
  return `GitHub answered ${status}`;
}
