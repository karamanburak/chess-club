import "server-only";
import { localPath } from "../safe-path";
import { exportable } from "../export";
import { offsiteTarget, sendOffsite, type OffsiteResult } from "../offsite";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { AsyncLocalStorage } from "node:async_hooks";
import { mutate, newId, readFresh, saveCount, wasPersisted } from "../db";
import { RESULTS } from "../elo";
import { formatDateTime, TIEBREAK_PRESETS } from "../queries";
import { currentPlayerId, deviceKey, ensureDeviceKey, isAdmin, isMember } from "../auth";
import { UserError } from "../errors";
import { counterFor, failAttempt, isLocked, LOCK_MAX_FAILS, reserveAttempt, trustDevice } from "../lockout";
import { dicts, fmt, pickLang, type Dict } from "../i18n";
import { getT } from "../lang";
import { ntfyTopic, sendNotifications, type Notification } from "../notify";
import { sendSlack, slackWebhook, type SlackMessage } from "../slack";
import { pushKeys, sendPush, type PushMessage } from "../push";
import { slackLine, type SlackFacts } from "../slack-lines";
import { requestOrigin } from "../request-url";
import { localDay, localStamp, zonedToUtc } from "../time";
import type { Challenge, Database, Game, GameResult, PairingMode, TiebreakKey, Tournament } from "../types";

/**
 * What every server action shares: form parsing, the `run()`/`attempt()` wrappers with their club gate, the actor store
 * behind the activity log and the notifications, and the guards. No "use server" here: these are helpers, not actions.
 * The actions themselves live next to this file, one module per area, and `src/lib/actions.ts` re-exports them all.
 */

/** Longest text any form field may store; the club lives in one JSON document, so nothing may inflate it. */
const FIELD_MAX = 1000;
/** Names of players, tournaments, seasons and the club. */
const NAME_MAX = 80;

export function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === "string" ? v.trim().slice(0, FIELD_MAX) : "";
}

export function nameField(fd: FormData): string {
  return str(fd, "name").slice(0, NAME_MAX).trim();
}

export function num(fd: FormData, key: string, fallback: number): number {
  const n = Number(str(fd, key));
  return Number.isFinite(n) && str(fd, key) !== "" ? n : fallback;
}

export type Msgs = Dict["errors"];

export const TOURNAMENT_STATUSES: readonly Tournament["status"][] = ["planned", "running", "finished"];
/** A Swiss event longer than this is a typo, not a plan. */
export const MAX_ROUNDS = 30;

/** The user-facing messages in this request's language. Fetch it before mutate(): its callback is synchronous. */
export async function msgs(): Promise<Msgs> {
  return (await getT()).t.errors;
}

export function parseResult(value: string, E: Msgs): GameResult {
  if (!RESULTS.includes(value as GameResult)) throw new UserError(fmt(E.invalidResult, { value }));
  return value as GameResult;
}

export function revalidateAll() {
  revalidatePath("/", "layout");
}

/* ------------------------------------------------------------------ */
/* Action plumbing: user-facing errors, activity log                   */
/* ------------------------------------------------------------------ */

/** A phone notification or Slack post queued inside mutate(), with the state it was written into (sent only if that one was saved). */
type PendingNote = Notification & { from: Database };
type PendingSlack = SlackMessage & { from: Database };
/** A Web Push to one player's phones, queued the same way. */
type PendingPush = PushMessage & { playerId: string; from: Database };

interface Actor {
  admin: boolean;
  /** Address the request came in on, for the "tap to open" link of phone notifications. */
  origin: string;
  /** Activity lines written during this action, sent to the admin's phone once the action is through. */
  notes: PendingNote[];
  /** Challenge news for the club's Slack channel, sent the same way. */
  slack: PendingSlack[];
  /** Challenge news for one player's own phones (Web Push), sent the same way. */
  push: PendingPush[];
  /** The claimed player acting. */
  me: string | null;
  /** saveCount() when the action began: a higher one afterwards means it changed the club. */
  saves: number;
}

const actor = new AsyncLocalStorage<Actor>();

async function beginActor(): Promise<Actor> {
  return { admin: await isAdmin(), origin: await requestOrigin(), notes: [], slack: [], push: [], me: await currentPlayerId(), saves: saveCount() };
}

/** A redirect() is a thrown signal, not a failure: the action's writes went through. */
function isRedirect(e: unknown): boolean {
  return typeof e === "object" && e !== null && typeof (e as { digest?: unknown }).digest === "string" && (e as { digest: string }).digest.startsWith("NEXT_REDIRECT");
}

/**
 * Pushes this action's activity lines to the phone after the response is out. mutate() reruns its callback on a
 * version conflict: lines from an attempt that lost were never saved and are dropped, and a line queued twice
 * is sent once.
 */
function notifyPhone(a: Actor): void {
  const once = <T extends { text: string; from: Database }>(list: T[]) => {
    const seen = new Set<string>();
    return list.filter((n) => wasPersisted(n.from) && !seen.has(n.text) && seen.add(n.text));
  };
  const phone = ntfyTopic() ? once(a.notes).map((n): Notification => ({ text: n.text, title: n.title, admin: n.admin, url: n.url })) : [];
  const slack = slackWebhook() ? once(a.slack).map((n): SlackMessage => ({ text: n.text, url: n.url, linkLabel: n.linkLabel })) : [];
  if (phone.length) after(() => sendNotifications(phone));
  if (slack.length) after(() => sendSlack(slack));
  const seen = new Set<string>();
  const pushes = pushKeys()
    ? a.push.filter((n) => wasPersisted(n.from) && !seen.has(`${n.playerId}|${n.body}`) && seen.add(`${n.playerId}|${n.body}`))
    : [];
  if (pushes.length) after(() => deliverPush(pushes));
  if (saveCount() !== a.saves && offsiteTarget()) after(() => copyOffsite());
}

let offsiteQueue: Promise<void> = Promise.resolve();
let offsiteWaiting = false;
/** The club day this instance last wrote a failed off-site copy into the activity log (once a day is enough). */
let offsiteFailedOn = "";

/**
 * Copies the club to the GitHub repository (offsite.ts) after a change. One copy runs at a time and at most one
 * waits: a burst of results ends in one more copy of the final state instead of one per result.
 */
function copyOffsite(): Promise<void> {
  if (offsiteWaiting) return offsiteQueue;
  offsiteWaiting = true;
  offsiteQueue = offsiteQueue.then(async () => {
    offsiteWaiting = false;
    const res = await pushOffsite();
    if (!res || res.ok) return;
    console.warn(`[offsite] ${res.error}`);
    const day = localDay();
    if (offsiteFailedOn === day) return;
    offsiteFailedOn = day;
    const text = `Off-site backup failed: ${res.error}`;
    try {
      const db = await mutate((db) => {
        log(db, text);
        return db;
      });
      if (ntfyTopic() && !db.settings.clubNotifyOff) await sendNotifications([{ text, title: db.settings.club.name, admin: false, url: "" }]);
    } catch (e) {
      console.warn(`[offsite] could not log the failure: ${e instanceof Error ? e.message : String(e)}`);
    }
  });
  return offsiteQueue;
}

/** Sends the stored state as it is now (the "with PINs" export). Null while no repository is configured. */
export async function pushOffsite(): Promise<OffsiteResult | null> {
  const target = offsiteTarget();
  if (!target) return null;
  try {
    const content = JSON.stringify(exportable(await readFresh(), { pins: true }), null, 2);
    return await sendOffsite(target, content, `Backup ${localStamp(new Date().toISOString())}`);
  } catch (e) {
    return { ok: false, error: `The club could not be read (${e instanceof Error ? e.name : "error"})` };
  }
}

/** Sends queued pushes to the subscriptions saved with that state, then forgets the ones the push service calls gone. */
async function deliverPush(list: PendingPush[]): Promise<void> {
  const jobs = list
    .map((n) => ({ subs: n.from.players.find((p) => p.id === n.playerId)?.pushSubs ?? [], message: { title: n.title, body: n.body, url: n.url } }))
    .filter((j) => j.subs.length);
  const { gone } = await sendPush(jobs);
  if (!gone.length) return;
  await mutate((db) => {
    for (const p of db.players) if (p.pushSubs) p.pushSubs = p.pushSubs.filter((s) => !gone.includes(s.endpoint));
  });
}

/** Builds the URL of the page the request came from, with the message attached as a flash toast. */
function flashUrl(referer: string | null, message: string): string {
  let pathname = "/";
  let search = new URLSearchParams();
  if (referer) {
    try {
      const u = new URL(referer);
      pathname = localPath(u.pathname);
      search = u.searchParams;
    } catch {
      /* keep defaults */
    }
  }
  search.set("flash", message);
  return `${pathname}?${search.toString()}`;
}

/**
 * The member code guards actions too, not only pages: proxy.ts lets /join and /admin through, and a server action
 * can be posted to any page. Only the ways in (join, admin sign-in and recovery, language) are OPEN.
 */
type Gate = "club" | "open";
const CLUB: Gate = "club";
export const OPEN_GATE: Gate = "open";

/**
 * Runs a form action. A UserError does not crash to the error boundary (whose
 * message Next.js hides in production) but sends the user back to the page
 * they were on with the message shown as a toast.
 */
export async function run(fn: () => void | Promise<void>, gate: Gate = CLUB): Promise<void> {
  const h = await headers();
  if (gate === CLUB && !(await isMember())) redirect("/join");
  const a = await beginActor();
  try {
    await actor.run(a, fn);
    notifyPhone(a);
  } catch (e) {
    if (e instanceof UserError || isRedirect(e)) notifyPhone(a);
    if (e instanceof UserError) redirect(flashUrl(h.get("referer"), e.message));
    throw e;
  }
}

/** Like run(), for actions called directly from client components: the error is returned instead of redirecting. */
export async function attempt(fn: () => void | Promise<void>, gate: Gate = CLUB): Promise<{ error?: string }> {
  if (gate === CLUB && !(await isMember())) return { error: (await msgs()).joinFirst };
  const a = await beginActor();
  try {
    await actor.run(a, fn);
    notifyPhone(a);
    return {};
  } catch (e) {
    if (e instanceof UserError || isRedirect(e)) notifyPhone(a);
    if (e instanceof UserError) return { error: e.message };
    throw e;
  }
}

const LOG_KEEP = 500;

/**
 * Appends a line to the activity log. Must be called inside the mutate() that persists the change.
 * The same line is queued for the phone (see notifyPhone) when NTFY_TOPIC is set.
 */
export function log(db: Database, text: string): void {
  const who = actor.getStore();
  db.activity.push({ id: newId(), at: new Date().toISOString(), admin: who?.admin ?? false, text });
  if (db.activity.length > LOG_KEEP) db.activity.splice(0, db.activity.length - LOG_KEEP);
  if (!db.settings.clubNotifyOff) who?.notes.push({ text, title: db.settings.club.name, admin: who.admin, url: who.origin ? `${who.origin}/admin#activity` : "", from: db });
}

/**
 * Posts a line about challenge `c` to the club's Slack channel (new, agreed, result), in the club's language.
 * Queued like log() lines and sent after the action went through; nothing while the switch is off or no webhook is set.
 */
export function tellClub(db: Database, c: Challenge, text: (m: Dict["challenges"]["slack"], f: SlackFacts) => string): void {
  const who = actor.getStore();
  if (!who || db.settings.slackOff || !slackWebhook()) return;
  const lang = pickLang(db.settings.language);
  who.slack.push({ text: slackLine(db, c, lang, text), url: who.origin ? `${who.origin}/challenges` : "", linkLabel: dicts[lang].challenges.slack.link, from: db });
}

/**
 * Tells the players of challenge `c` about a change on their own phones (Web Push), except whoever made it: when the
 * admin acts for someone, both hear of it. In the club's language, like Slack; `by` is the other side's name.
 * Nothing while the Admin switch is off or no VAPID keys are set.
 */
export function tellPlayers(db: Database, c: Challenge, text: (m: Dict["challenges"]["push"], f: { by: string; details: string; when: string }) => string): void {
  const who = actor.getStore();
  if (!who || db.settings.pushOff || !pushKeys()) return;
  const lang = pickLang(db.settings.language);
  const m = dicts[lang].challenges;
  const format = c.session ? fmt(m.sessionPill, { duration: m.durations[String(c.session.minutes) as keyof typeof m.durations] ?? String(c.session.minutes) }) : c.timeControl;
  const when = formatDateTime(c.at, lang);
  const details = [when, c.place, format].filter(Boolean).join(" · ");
  for (const playerId of [c.fromId, c.toId]) {
    if (playerId === who.me) continue;
    const other = playerId === c.fromId ? c.toId : c.fromId;
    who.push.push({ playerId, title: db.settings.club.name, body: text(m.push, { by: nameOf(db, other), details, when }), url: "/challenges", from: db });
  }
}

/**
 * Tells the two players of tournament game `g` on their own phones (Web Push) that its time changed, except whoever
 * changed it. Same switches and language as tellPlayers(); `opponent` is the other side's name.
 */
export function tellBoard(db: Database, g: Game, t: Tournament, text: (m: Dict["tournaments"]["schedule"]["push"], f: { opponent: string; tournament: string; details: string }) => string): void {
  const who = actor.getStore();
  if (!who || db.settings.pushOff || !pushKeys()) return;
  const lang = pickLang(db.settings.language);
  const details = [g.scheduledAt ? formatDateTime(g.scheduledAt, lang) : "", g.place ?? ""].filter(Boolean).join(" · ");
  for (const playerId of [g.whiteId, g.blackId]) {
    if (playerId === who.me) continue;
    const opponent = nameOf(db, playerId === g.whiteId ? g.blackId : g.whiteId);
    who.push.push({ playerId, title: db.settings.club.name, body: text(dicts[lang].tournaments.schedule.push, { opponent, tournament: t.name, details }), url: `/tournaments/${t.id}`, from: db });
  }
}

/** Who is acting: the admin may edit any game, a claimed device only its own boards. */
export async function whoActs(): Promise<{ admin: boolean; me: string | null }> {
  return { admin: await isAdmin(), me: await currentPlayerId() };
}

/**
 * Organising the club (club nights, tournaments, rounds, participants) is for members: a device that
 * claimed a player, or the admin. A guest browsing the address can look but not touch.
 */
export async function requireMember(): Promise<void> {
  const who = await whoActs();
  if (!who.admin && !who.me) throw new UserError((await msgs()).membersOnly);
}

type LockKey = "adminLock" | "memberLock";

/**
 * Claims one try at a club secret before it is checked (see lockout.ts); false while it is locked for this device.
 * A device that answered right before runs against its own counter, so strangers cannot lock it out.
 */
export async function reserveTry(key: LockKey): Promise<boolean> {
  const device = await deviceKey();
  return mutate((db) => reserveAttempt(counterFor((db.settings[key] ??= {}), device)));
}

/** The claimed try was wrong: locks once the window's tries are used up, logs that, and says whether it is locked now. */
export async function failTry(key: LockKey, what: string): Promise<boolean> {
  const device = await deviceKey();
  return mutate((db) => {
    const l = counterFor((db.settings[key] ??= {}), device);
    const minutes = failAttempt(l);
    if (minutes) log(db, `${what} locked for ${minutes} minutes after ${LOCK_MAX_FAILS} wrong tries${l === db.settings[key] ? "" : " on one device"}`);
    return isLocked(l);
  });
}

/** The right answer: this device's counter starts fresh and the device gets a counter of its own from now on. */
export async function clearTries(key: LockKey): Promise<void> {
  const device = await ensureDeviceKey();
  await mutate((db) => {
    trustDevice((db.settings[key] ??= {}), device);
  });
}

export function mayEditGame(who: { admin: boolean; me: string | null }, g: Pick<Game, "whiteId" | "blackId">): boolean {
  return who.admin || (!!who.me && (g.whiteId === who.me || g.blackId === who.me));
}

export function nameOf(db: Database, id: string): string {
  return db.players.find((p) => p.id === id)?.name ?? "?";
}

export function whereOf(db: Database, g: Game): string {
  if (g.tournamentId) return db.tournaments.find((t) => t.id === g.tournamentId)?.name ?? "Tournament";
  if (g.sessionId) return "Club night";
  return "Friendly";
}

/** A "YYYY-MM-DD" from a form. Empty or today (club time) means right now; an earlier day is stamped at noon club time so it sorts before today's games. */
export function playedAt(date: string, E: Msgs): string {
  const today = localDay();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date === today) return new Date().toISOString();
  if (date > today) throw new UserError(E.dateInFuture);
  return zonedToUtc(date, "12:00") ?? new Date().toISOString();
}

/** The bye's worth from a form ("0.5" or "1"); anything else (field missing) keeps the fallback. */
export function byePointsFrom(fd: FormData, fallback: number): number {
  const raw = str(fd, "byePoints");
  return raw === "0.5" ? 0.5 : raw === "1" ? 1 : fallback;
}

export function parseMode(raw: string): PairingMode {
  return raw === "swiss" || raw === "roundrobin" || raw === "knockout" ? raw : "random";
}

export function tiebreaksFrom(fd: FormData, fallback: TiebreakKey[]): TiebreakKey[] {
  const preset = TIEBREAK_PRESETS.find((p) => p.key === str(fd, "tiebreaks"));
  return preset ? [...preset.order] : fallback;
}
