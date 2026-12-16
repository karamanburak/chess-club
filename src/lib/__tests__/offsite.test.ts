import { describe, expect, test } from "bun:test";
import { blobSha, OFFSITE_FILE, offsiteLookup, offsiteTarget, offsiteWrite, sendOffsite, type OffsiteTarget } from "../offsite";

const TOKEN = "github_pat_11ABCDEFG0123456789_abcdefghij";
const target: OffsiteTarget = { repo: "someone/club-backups", token: TOKEN };

/** A stand-in for GitHub's contents API: answers from a queue and records what was asked. */
function fakeGitHub(answers: { status: number; body?: unknown }[]) {
  const calls: { method: string; url: string; body?: { message: string; content: string; sha?: string } }[] = [];
  const fetcher = async (url: string, init: RequestInit) => {
    calls.push({ method: String(init.method), url, body: init.body ? JSON.parse(init.body as string) : undefined });
    const next = answers.shift();
    if (!next) throw new Error("no answer queued");
    return new Response(JSON.stringify(next.body ?? {}), { status: next.status });
  };
  return { calls, fetcher };
}

describe("offsiteTarget", () => {
  test("needs both a well-formed repository and a token", () => {
    expect(offsiteTarget({})).toBeNull();
    expect(offsiteTarget({ BACKUP_GITHUB_REPO: "someone/club-backups" })).toBeNull();
    expect(offsiteTarget({ BACKUP_GITHUB_TOKEN: TOKEN })).toBeNull();
    expect(offsiteTarget({ BACKUP_GITHUB_REPO: " someone/club-backups ", BACKUP_GITHUB_TOKEN: ` ${TOKEN} ` })).toEqual(target);
    for (const bad of ["club-backups", "https://github.com/someone/club-backups", "someone/club/backups", "some one/x", "someone/x?y"]) {
      expect(offsiteTarget({ BACKUP_GITHUB_REPO: bad, BACKUP_GITHUB_TOKEN: TOKEN })).toBeNull();
    }
    expect(offsiteTarget({ BACKUP_GITHUB_REPO: "someone/club-backups", BACKUP_GITHUB_TOKEN: "short" })).toBeNull();
  });
});

describe("requests", () => {
  test("blobSha is git's id of the content", () => {
    // `printf 'hello\n' | git hash-object --stdin`
    expect(blobSha("hello\n")).toBe("ce013625030ba8dba906f756967f9e9ca394464a");
  });

  test("the write goes to club.json of that repository only, base64, umlauts intact", () => {
    const { url, init } = offsiteWrite(target, '{"name":"Türkischer Schachclub"}', "Backup 2026-12-14 21:03", "abc");
    expect(url).toBe(`https://api.github.com/repos/someone/club-backups/contents/${OFFSITE_FILE}`);
    expect(init.method).toBe("PUT");
    const body = JSON.parse(init.body as string);
    expect(Buffer.from(body.content, "base64").toString("utf8")).toBe('{"name":"Türkischer Schachclub"}');
    expect(body).toMatchObject({ message: "Backup 2026-12-14 21:03", sha: "abc" });
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
    expect(offsiteLookup(target).init.method).toBe("GET");
    expect("sha" in JSON.parse(offsiteWrite(target, "{}", "m").init.body as string)).toBe(false);
  });
});

describe("sendOffsite", () => {
  test("first copy: no file yet, written without a sha", async () => {
    const gh = fakeGitHub([{ status: 404 }, { status: 201 }]);
    expect(await sendOffsite(target, "{}", "m", gh.fetcher)).toEqual({ ok: true, changed: true });
    expect(gh.calls.map((c) => c.method)).toEqual(["GET", "PUT"]);
    expect(gh.calls[1].body?.sha).toBeUndefined();
  });

  test("a later copy replaces the stored file by its sha", async () => {
    const gh = fakeGitHub([{ status: 200, body: { sha: "old" } }, { status: 200 }]);
    expect(await sendOffsite(target, '{"a":1}', "m", gh.fetcher)).toEqual({ ok: true, changed: true });
    expect(gh.calls[1].body?.sha).toBe("old");
  });

  test("an unchanged state is not committed again", async () => {
    const gh = fakeGitHub([{ status: 200, body: { sha: blobSha('{"a":1}') } }]);
    expect(await sendOffsite(target, '{"a":1}', "m", gh.fetcher)).toEqual({ ok: true, changed: false });
    expect(gh.calls).toHaveLength(1);
  });

  test("a conflict with another writer is retried once with the new sha", async () => {
    const gh = fakeGitHub([{ status: 200, body: { sha: "one" } }, { status: 409 }, { status: 200, body: { sha: "two" } }, { status: 200 }]);
    expect(await sendOffsite(target, "{}", "m", gh.fetcher)).toEqual({ ok: true, changed: true });
    expect(gh.calls[3].body?.sha).toBe("two");
  });

  test("failures come back as text without the token, never as a throw", async () => {
    for (const status of [401, 403, 404]) {
      const gh = fakeGitHub(status === 404 ? [{ status: 404 }, { status: 404 }] : [{ status }]);
      const res = await sendOffsite(target, "{}", "m", gh.fetcher);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error).toContain(String(status));
        expect(res.error).not.toContain(TOKEN);
      }
    }
    const down = await sendOffsite(target, "{}", "m", async () => {
      throw new TypeError(`fetch failed for ${TOKEN}`);
    });
    expect(down.ok).toBe(false);
    if (!down.ok) expect(down.error).not.toContain(TOKEN);
  });
});
