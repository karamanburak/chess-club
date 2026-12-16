import Link from "next/link";
import { localDay } from "@/lib/time";
import { readDb } from "@/lib/db";
import { isMemberDevice } from "@/lib/auth";
import { GuestNotice } from "@/components/GuestNotice";
import { getT } from "@/lib/lang";
import { plural } from "@/lib/i18n";
import { createTournament } from "@/lib/actions";
import { leaderboard, tiebreakPresets } from "@/lib/queries";
import { Icon } from "@/components/icons";
import { SubmitButton } from "@/components/SubmitButton";
import { PageHeader, Section } from "@/components/ui";

export const dynamic = "force-dynamic";

const MODE_KEYS = ["random", "swiss", "roundrobin", "knockout"] as const;
/** Tailwind variants that react to the picked format without client JS. */
const AUTO_ROUNDS = "[form:has(input[name=pairingMode][value=roundrobin]:checked)_&]:opacity-50 [form:has(input[name=pairingMode][value=knockout]:checked)_&]:opacity-50";

/** The form behind "New tournament": its own page, so the list of tournaments is not squeezed next to a form used a few times a year. */
export default async function NewTournamentPage() {
  const { t: msg } = await getT();
  const db = await readDb();
  const member = await isMemberDevice();
  const players = leaderboard(db);
  const suggestedRounds = Math.max(3, Math.min(7, Math.ceil(Math.log2(Math.max(players.length, 2))) + 1));
  const modes = MODE_KEYS.map((value) => ({ value, ...msg.tournaments.modes[value] }));
  const f = msg.tournaments.form;

  return (
    <>
      <PageHeader
        eyebrow={
          <Link href="/tournaments" className="hover:text-fg">
            {msg.tournaments.backToList}
          </Link>
        }
        title={msg.tournaments.newTournament}
      />

      {!member ? (
        <GuestNotice />
      ) : (
        <form action={createTournament} className="grid gap-6 lg:grid-cols-[3fr_2fr]">
          <Section title={f.setup}>
            <div className="flex flex-col gap-4">
              <div>
                <label htmlFor="f-tournaments-form-name" className="label">{f.name}</label>
                <input id="f-tournaments-form-name" name="name" required className="w-full" placeholder={f.namePlaceholder} autoComplete="off" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="f-tournaments-form-date" className="label">{f.date}</label>
                  <input id="f-tournaments-form-date" name="date" type="date" defaultValue={localDay()} className="w-full" />
                </div>
                <div>
                  <label htmlFor="f-tournaments-form-timeControl" className="label">{f.timeControl}</label>
                  <input id="f-tournaments-form-timeControl" name="timeControl" className="w-full" placeholder="5+3" list="tc" />
                  <datalist id="tc">
                    <option value="3+2" />
                    <option value="5+0" />
                    <option value="5+3" />
                    <option value="10+0" />
                    <option value="10+5" />
                    <option value="15+10" />
                  </datalist>
                </div>
              </div>
              <fieldset>
                <legend className="label">{f.format}</legend>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {modes.map((m, i) => (
                    <label key={m.value} className="chip items-start">
                      <input type="radio" name="pairingMode" value={m.value} defaultChecked={i === 0} className="mt-0.5" />
                      <span>
                        <span className="font-medium">{m.label}</span>
                        <span className="block text-[11px] text-muted">{m.help}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <div className={`transition-opacity ${AUTO_ROUNDS}`}>
                <label htmlFor="f-tournaments-form-rounds" className="label">{f.rounds}</label>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <input id="f-tournaments-form-rounds" name="plannedRounds" type="number" min={1} max={30} defaultValue={suggestedRounds} className="w-24" />
                  <span className="text-xs text-muted">{f.formatHint}</span>
                </div>
              </div>
              {/* Only meaningful for a knockout; shown by CSS as soon as that radio is picked, no client JS needed. */}
              <fieldset className="hidden [form:has(input[name=pairingMode][value=knockout]:checked)_&]:flex flex-col gap-3 rounded-xl border border-accent/30 bg-accent/5 px-4 py-3">
                <legend className="label px-1">{f.knockoutOptions}</legend>
                <div>
                  <label htmlFor="f-tournaments-form-gamesPerMatchShort" className="label">{f.gamesPerMatchShort}</label>
                  <select id="f-tournaments-form-gamesPerMatchShort" name="gamesPerMatch" className="w-full" defaultValue="1">
                    <option value="1">{f.oneGameTiebreak}</option>
                    <option value="2">{f.twoGamesSwapped}</option>
                  </select>
                </div>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="thirdPlace" defaultChecked /> <span>{f.thirdPlaceShort}</span>
                </label>
              </fieldset>
              {/* The defaults fit almost every tournament, so these stay folded; a closed <details> still submits its fields. */}
              <details className="group">
                <summary className="cursor-pointer list-none inline-flex items-center gap-2 text-sm text-muted hover:text-fg">
                  <Icon name="chevron" className="h-3.5 w-3.5 -rotate-90 transition-transform group-open:rotate-0" />
                  {f.moreOptions}
                </summary>
                <div className="mt-3 flex flex-col gap-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 [form:has(input[name=pairingMode][value=knockout]:checked)_&]:hidden">
                    <div>
                      <label htmlFor="f-tournaments-form-tiebreaks" className="label">{f.tiebreaks}</label>
                      <select id="f-tournaments-form-tiebreaks" name="tiebreaks" className="w-full" defaultValue="club">
                        {tiebreakPresets(msg.tournaments.tiebreakPresets).map((p) => (
                          <option key={p.key} value={p.key}>
                            {p.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="f-tournaments-form-byeScores" className="label">{f.byeScores}</label>
                      <select id="f-tournaments-form-byeScores" name="byePoints" className="w-full" defaultValue={String(db.settings.byePoints)}>
                        <option value="1">{f.onePoint}</option>
                        <option value="0.5">{f.halfPoint}</option>
                      </select>
                    </div>
                  </div>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" name="rated" value="on" defaultChecked /> {f.ratedElo}
                  </label>
                  <input type="hidden" name="rated" value="off" />
                </div>
              </details>
            </div>
          </Section>

          <Section title={f.participants} right={<span className="text-xs text-muted">{plural(players.length, msg.common.playersN)}</span>}>
            {players.length === 0 ? (
              <p className="text-sm text-muted">{f.noActivePlayers}</p>
            ) : (
              <div className="grid grid-cols-2 gap-1.5 content-start">
                {players.map((p) => (
                  <label key={p.id} className="chip">
                    <input type="checkbox" name="participantIds" value={p.id} defaultChecked />
                    <span className="truncate">{p.name}</span>
                    <span className="ml-auto text-muted font-mono text-xs">{p.rating}</span>
                  </label>
                ))}
              </div>
            )}
            <div className="mt-auto pt-5 flex flex-col">
              <SubmitButton pendingText={f.creating}>{f.create}</SubmitButton>
            </div>
          </Section>
        </form>
      )}
    </>
  );
}
