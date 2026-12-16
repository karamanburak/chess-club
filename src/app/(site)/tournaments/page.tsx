import Link from "next/link";
import { readDb } from "@/lib/db";
import { currentPlayerId, isMemberDevice } from "@/lib/auth";
import { GuestNotice } from "@/components/GuestNotice";
import { getT } from "@/lib/lang";
import { fmt, plural } from "@/lib/i18n";
import { Icon } from "@/components/icons";
import { formatDate, playerMap, standings } from "@/lib/queries";
import { nameOf } from "@/lib/score";
import type { Tournament } from "@/lib/types";
import { Avatar, Empty, PageHeader, StatusBadge } from "@/components/ui";

export const dynamic = "force-dynamic";

export default async function TournamentsPage() {
  const { t: msg, lang } = await getT();
  const db = await readDb();
  const member = await isMemberDevice();
  const me = await currentPlayerId();
  const names = playerMap(db);
  const gameById = new Map(db.games.map((g) => [g.id, g]));
  /** The claimed player's unplayed board in the current round of a running tournament: the opponent's id. */
  const myOpponent = (t: Tournament): string | null => {
    const last = t.rounds[t.rounds.length - 1];
    if (!me || !last || t.status !== "running") return null;
    const p = last.pairings.find((x) => x.board > 0 && (x.whiteId === me || x.blackId === me));
    if (!p || gameById.get(p.gameId)?.result) return null;
    return p.whiteId === me ? p.blackId : p.whiteId;
  };
  // Tournaments that wait for a game of mine come first; the rest newest first.
  const list = [...db.tournaments].sort(
    (a, b) => Number(!!myOpponent(b)) - Number(!!myOpponent(a)) || b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt),
  );

  return (
    <>
      <PageHeader
        eyebrow={msg.tournaments.eyebrow}
        title={msg.tournaments.title}
        subtitle={<span>{fmt(msg.tournaments.totalN, { n: list.length })}</span>}
        actions={
          member ? (
            <Link href="/tournaments/new" className="btn btn-primary">
              <Icon name="trophy" className="h-4 w-4" /> {msg.tournaments.newTournament}
            </Link>
          ) : undefined
        }
      />

      {!member && <GuestNotice className="mb-6" />}
      {/* The list is the page; creating a tournament is the header button (its form lives on /tournaments/new). */}
      {/* A single tournament takes the full width: half a row next to an empty half leaves the header button hanging over a void. */}
      <div className="grid gap-4 md:grid-cols-2">
        <>
          {list.length === 0 ? (
            <div className="card md:col-span-2">
              <Empty icon="rook" title={msg.tournaments.noneYet}>{msg.tournaments.noneYetHint}</Empty>
            </div>
          ) : (
            list.map((t) => {
              const table = t.rounds.length ? standings(db, t) : [];
              const top = table[0];
              const progress = Math.round((t.rounds.length / t.plannedRounds) * 100);
              const opponent = myOpponent(t);
              return (
                <Link
                  key={t.id}
                  href={`/tournaments/${t.id}`}
                  className={`card transition-colors flex flex-col gap-3 ${list.length === 1 ? "md:col-span-2" : ""} ${opponent ? "border-accent/60 bg-accent/[0.06] hover:border-accent" : "hover:border-muted/60"}`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="font-semibold text-base truncate">{t.name}</div>
                      <div className="text-xs text-muted mt-0.5">
                        {formatDate(t.date, lang)} · {plural(t.participantIds.length, msg.common.playersN)} · {msg.tournaments.modes[t.pairingMode].label}
                        {t.timeControl && ` · ${t.timeControl}`}
                        {!t.rated && ` · ${msg.common.unrated}`}
                      </div>
                    </div>
                    <StatusBadge status={t.status} />
                  </div>
                  <div className="flex items-center gap-3">
                    <div className="flex-1 h-1.5 rounded-full bg-panel-2 overflow-hidden">
                      <div className={`h-full rounded-full ${t.status === "finished" ? "bg-win" : "bg-accent"}`} style={{ width: `${progress}%` }} />
                    </div>
                    <span className="text-xs text-muted font-mono whitespace-nowrap">
                      {fmt(msg.tournaments.roundsShort, { n: t.rounds.length, total: t.plannedRounds })}
                    </span>
                  </div>
                  {opponent && (
                    <div className="flex items-center gap-2 text-sm font-medium">
                      <Avatar id={opponent} name={nameOf(names, opponent)} size="xs" />
                      {fmt(msg.home.liveYouPlay, { name: nameOf(names, opponent) })}
                    </div>
                  )}
                  {top && (
                    <div className="flex items-center gap-2 text-sm">
                      <span className="text-muted text-xs uppercase tracking-wider">{t.status === "finished" ? msg.tournaments.winner : msg.tournaments.leading}</span>
                      <Avatar id={top.playerId} name={top.name} size="xs" />
                      <span className="font-medium">{top.name}</span>
                      <span className="font-mono text-accent">{top.points}</span>
                    </div>
                  )}
                </Link>
              );
            })
          )}
        </>
      </div>
    </>
  );
}
