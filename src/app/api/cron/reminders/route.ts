import { timingSafeEqual } from "node:crypto";
import { mutate } from "@/lib/db";
import { dicts, pickLang } from "@/lib/i18n";
import { pushKeys, sendPush } from "@/lib/push";
import { claimReminders, cronSecret, type Reminder } from "@/lib/reminders";
import type { PushSub } from "@/lib/types";

export const dynamic = "force-dynamic";

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * Called once a day by the scheduler (vercel.json: a Vercel Cron Job, which sends `Authorization: Bearer CRON_SECRET`):
 * pushes the morning reminders to the players' phones. /api is outside the proxy, so the secret is the only gate;
 * without CRON_SECRET (16+ characters) the route is off. Safe to call twice: the club day is claimed in the data.
 */
export async function GET(req: Request) {
  const secret = cronSecret();
  if (!secret) return new Response("Reminders are off: CRON_SECRET is not set", { status: 503 });
  if (!same(req.headers.get("authorization") ?? "", `Bearer ${secret}`)) return new Response("Unauthorized", { status: 401 });
  if (!pushKeys()) return Response.json({ sent: 0, reason: "push keys missing" });

  const jobs = await mutate((db) => {
    if (db.settings.pushOff) return null;
    const list: Reminder[] = claimReminders(db, new Date(), dicts[pickLang(db.settings.language)].home.remind);
    const title = db.settings.club.name;
    return list
      .map((r) => ({ subs: (db.players.find((p) => p.id === r.playerId)?.pushSubs ?? []) as PushSub[], message: { title, body: r.body, url: r.url } }))
      .filter((j) => j.subs.length > 0);
  });
  if (jobs === null) return Response.json({ sent: 0, reason: "push switched off" });

  const { gone } = await sendPush(jobs);
  // Subscriptions the push service calls gone are forgotten, as after any other push.
  if (gone.length) {
    await mutate((db) => {
      for (const p of db.players) if (p.pushSubs) p.pushSubs = p.pushSubs.filter((s) => !gone.includes(s.endpoint));
    });
  }
  return Response.json({ sent: jobs.length });
}
