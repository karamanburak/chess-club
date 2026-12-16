import Link from "next/link";
import { Suspense } from "react";
import { readDb } from "@/lib/db";
import { isAdmin } from "@/lib/auth";
import { getT } from "@/lib/lang";
import { fmt, plural } from "@/lib/i18n";
import { deleteGame } from "@/lib/actions";
import { completedGames, formatDate, formatDateTime, formatMonth, monthsWithGames, playerMap, resultLabel } from "@/lib/queries";
import { ConfirmButton } from "@/components/ConfirmButton";
import { ResultButtons } from "@/components/ResultButtons";
import { MonthSelect } from "@/components/MonthSelect";
import { SearchBox } from "@/components/SearchBox";
import { ColorDot, Empty, PageHeader, Pager, PlayerLink, RatingDelta, Section } from "@/components/ui";
import { nameOf } from "@/lib/score";
import { dayOf, localMonth } from "@/lib/time";

export const dynamic = "force-dynamic";
const PAGE = 50;
/** Recent months shown as buttons; older ones go into one dropdown, so the row never grows. */
const MONTH_CHIPS = 3;

export default async function GamesPage({ searchParams }: PageProps<"/games">) {
  const sp = await searchParams;
  const { t, lang } = await getT();
  const db = await readDb();
  const admin = await isAdmin();
  const names = playerMap(db);
  const tournaments = new Map(db.tournaments.map((t) => [t.id, t]));
  const q = (typeof sp.q === "string" ? sp.q : "").toLowerCase();
  const kind = typeof sp.kind === "string" ? sp.kind : "all";
  const month = typeof sp.month === "string" ? sp.month : "";
  const page = Math.max(1, Number(sp.page) || 1);

  let games = completedGames(db);
  if (q) games = games.filter((g) => [g.whiteId, g.blackId].some((id) => nameOf(names, id, "").toLowerCase().includes(q)));
  if (kind === "tournament") games = games.filter((g) => g.tournamentId);
  if (kind === "night") games = games.filter((g) => g.sessionId);
  if (kind === "friendly") games = games.filter((g) => !g.tournamentId && !g.sessionId);
  // Months in club time: a game finished at 00:30 on 1 October (Berlin) belongs to October, not to September in UTC.
  if (month) games = games.filter((g) => !!g.completedAt && localMonth(new Date(g.completedAt)) === month);
  const total = games.length;
  const pages = Math.max(1, Math.ceil(total / PAGE));
  games = games.slice((page - 1) * PAGE, page * PAGE);

  const months = monthsWithGames(db);
  const monthLabel = (m: string) => `${formatMonth(m, lang).slice(0, 3)} ${m.slice(0, 4)}`;

  const link = (over: Record<string, string | number | undefined>) => {
    const p = new URLSearchParams();
    const all = { q, kind, month, page: 1, ...over };
    for (const [k, v] of Object.entries(all)) if (v && String(v) !== "all" && !(k === "page" && v === 1)) p.set(k, String(v));
    const s = p.toString();
    return s ? `/games?${s}` : "/games";
  };
  const pageHref = (n: number) => link({ page: n });

  /** Phone list: games of the same club day and event sit under one heading. */
  const groupKey = (g: (typeof games)[number]) =>
    `${g.completedAt ? dayOf(g.completedAt) : ""}|${g.tournamentId ? `${g.tournamentId}#${g.round}` : (g.sessionId ?? "friendly")}|${g.rated}`;

  /** What both layouts need per game: names, who won, and the event cell. */
  const row = (g: (typeof games)[number]) => {
    const tr = g.tournamentId ? tournaments.get(g.tournamentId) : null;
    return {
      tr,
      /** The admin corrects friendlies here; tournament and club-night boards have their own pages. */
      fix: admin && !g.tournamentId && !g.sessionId,
      ww: g.result === "1-0" || g.result === "+/-",
      bw: g.result === "0-1" || g.result === "-/+",
      wn: nameOf(names, g.whiteId),
      bn: nameOf(names, g.blackId),
      event: (
        <>
          {tr ? (
            <Link href={`/tournaments/${tr.id}`} className="hover:text-accent">
              {tr.name} · {fmt(t.games.roundShort, { n: g.round })}
            </Link>
          ) : g.sessionId ? (
            <Link href={`/pairing/${g.sessionId}`} className="hover:text-accent">
              {t.common.clubNight}
            </Link>
          ) : (
            t.games.friendly
          )}
          {!g.rated && <span className="ml-1 badge border-muted/40">{t.common.unrated}</span>}
        </>
      ),
    };
  };

  return (
    <>
      <PageHeader
        eyebrow={t.games.eyebrow}
        title={t.games.title}
        subtitle={<span>{plural(total, q || kind !== "all" || month ? t.games.countMatch : t.games.countAll)}</span>}
        actions={
          <Suspense>
            <SearchBox placeholder={t.games.searchPlaceholder} />
          </Suspense>
        }
      />
      {/* Two filters, two labelled rows: what kind of game, and which month. */}
      <div className="flex flex-col gap-2 mb-4 no-print">
        <div className="flex flex-wrap items-center gap-2">
        <span className="stat-label w-14 shrink-0">{t.games.filterKind}</span>
        {[
          ["all", t.games.filterAll],
          ["night", t.games.filterNights],
          ["tournament", t.games.filterTournaments],
          ["friendly", t.games.filterFriendlies],
        ].map(([k, l]) => (
          <Link key={k} href={link({ kind: k })} className={`btn btn-sm ${kind === k ? "btn-primary" : ""}`}>
            {l}
          </Link>
        ))}
        {/* One month only: the filter would repeat "All", so it stays away until there is a second month. */}
        </div>
        {(months.length > 1 || month) && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="stat-label w-14 shrink-0">{t.games.filterMonth}</span>
            <Link href={link({ month: "" })} className={`btn btn-sm ${!month ? "btn-primary" : ""}`}>
              {t.games.anyMonth}
            </Link>
            {months.slice(0, MONTH_CHIPS).map((m) => (
              <Link key={m} href={link({ month: m })} className={`btn btn-sm ${month === m ? "btn-primary" : ""}`}>
                {monthLabel(m)}
              </Link>
            ))}
            {months.length > MONTH_CHIPS && (
              <MonthSelect
                options={months.slice(MONTH_CHIPS).map((m) => ({ value: m, label: monthLabel(m), href: link({ month: m }) }))}
                value={month}
                label={t.games.earlierMonths}
                placeholder={t.games.earlierMonths}
              />
            )}
          </div>
        )}
      </div>

      <Section title={t.games.results} flush right={pages > 1 ? <Pager page={page} pages={pages} href={pageHref} /> : undefined}>
        {games.length === 0 ? (
          <Empty icon="list" title={t.games.noGames}>{t.games.noMatch}</Empty>
        ) : (
          <>
            {/* Phone: one card per game, no horizontal scrolling. */}
            <ul className="sm:hidden divide-y divide-line/60">
              {games.map((g, i) => {
                const r = row(g);
                // Games of one day and one event (a round, a club night, friendlies) share a heading, so each game is one line.
                const head = groupKey(g) !== (i > 0 ? groupKey(games[i - 1]) : null);
                return (
                  <li key={g.id} className="flex flex-col">
                    {head && (
                      <div className="flex items-center justify-between gap-2 px-4 py-1.5 text-xs text-muted bg-panel-2/50">
                        <span className="whitespace-nowrap font-medium">{g.completedAt && formatDate(g.completedAt, lang)}</span>
                        <span className="truncate">{r.event}</span>
                      </div>
                    )}
                    <div className="px-4 py-2.5 flex flex-col gap-1.5">
                    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 text-sm">
                      <span className={`flex items-center justify-end gap-1.5 min-w-0 text-right ${r.ww ? "font-semibold" : r.bw ? "text-muted" : ""}`}>
                        <RatingDelta before={g.whiteRatingBefore} after={g.whiteRatingAfter} />
                        <PlayerLink id={g.whiteId} name={r.wn} className="truncate" />
                      </span>
                      {r.fix ? (
                        <ResultButtons gameId={g.id} current={g.result} names={{ white: r.wn, black: r.bn }} allowClear={false} />
                      ) : (
                        <span className="font-mono text-xs px-2 py-0.5 rounded bg-panel-2 border border-line">{resultLabel(g.result)}</span>
                      )}
                      <span className={`flex items-center gap-1.5 min-w-0 ${r.bw ? "font-semibold" : r.ww ? "text-muted" : ""}`}>
                        <PlayerLink id={g.blackId} name={r.bn} className="truncate" />
                        <RatingDelta before={g.blackRatingBefore} after={g.blackRatingAfter} />
                      </span>
                    </div>
                    {admin && !r.tr && (
                      <div className="flex justify-end">
                        <ConfirmButton action={deleteGame.bind(null, g.id)} className="btn btn-sm btn-danger" confirmLabel={t.common.delete}>
                          {t.common.delete}
                        </ConfirmButton>
                      </div>
                    )}
                    </div>
                  </li>
                );
              })}
            </ul>

            {/* Tablet and up: the table. */}
            <div className="hidden sm:block scroll-x">
              <table className="table">
                <thead>
                  <tr>
                    <th>{t.games.date}</th>
                    <th className="text-right">
                      <span className="inline-flex items-center gap-1.5">
                        <ColorDot color="white" decorative /> {t.common.white}
                      </span>
                    </th>
                    <th className="text-center">{t.common.result}</th>
                    <th>
                      <span className="inline-flex items-center gap-1.5">
                        <ColorDot color="black" decorative /> {t.common.black}
                      </span>
                    </th>
                    <th>{t.games.event}</th>
                    {admin && (
                      <th>
                        <span className="sr-only">{t.common.delete}</span>
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {games.map((g) => {
                    const r = row(g);
                    return (
                      <tr key={g.id} className="hover:bg-panel-2/50">
                        <td className="text-muted text-xs whitespace-nowrap">{g.completedAt && formatDateTime(g.completedAt, lang)}</td>
                        <td className={`text-right nowrap ${r.ww ? "font-semibold" : r.bw ? "text-muted" : ""}`}>
                          <RatingDelta before={g.whiteRatingBefore} after={g.whiteRatingAfter} className="mr-2" />
                          <PlayerLink id={g.whiteId} name={r.wn} />
                          <span className="text-xs text-muted font-mono ml-1.5">{g.whiteRatingBefore}</span>
                        </td>
                        <td className="text-center nowrap">
                          {r.fix ? (
                            <ResultButtons gameId={g.id} current={g.result} names={{ white: r.wn, black: r.bn }} allowClear={false} />
                          ) : (
                            <span className="font-mono text-xs px-2 py-0.5 rounded bg-panel-2 border border-line">{resultLabel(g.result)}</span>
                          )}
                        </td>
                        <td className={`nowrap ${r.bw ? "font-semibold" : r.ww ? "text-muted" : ""}`}>
                          <span className="text-xs text-muted font-mono mr-1.5">{g.blackRatingBefore}</span>
                          <PlayerLink id={g.blackId} name={r.bn} />
                          <RatingDelta before={g.blackRatingBefore} after={g.blackRatingAfter} className="ml-2" />
                        </td>
                        <td className="text-xs text-muted">{r.event}</td>
                        {admin && (
                          <td className="text-right">
                            {!r.tr && (
                              <ConfirmButton action={deleteGame.bind(null, g.id)} className="btn btn-sm btn-danger" confirmLabel={t.common.delete}>
                                {t.common.delete}
                              </ConfirmButton>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
        {pages > 1 && (
          <div className="px-5 py-3 border-t border-line flex justify-end">
            <Pager page={page} pages={pages} href={pageHref} />
          </div>
        )}
      </Section>
    </>
  );
}
