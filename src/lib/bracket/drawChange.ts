import type { Prisma, PrismaClient } from "@prisma/client";
import { archiveCurrentTournament } from "../archive";
import { isMissingTable } from "../v2/reset";
import { writeCourtStage } from "../v2/server";
import { isRotatingPartners, type TiebreakMode, type TournamentFormat } from "../types";
import { countCarried, takesResults, type CarriedMatch } from "./carry";
import { validateField } from "./formats";
import type { ScoringChoice } from "./scoringInput";
import { seedTournament } from "./seed";

export interface DrawChange {
  format: TournamentFormat;
  names: string[];
  discipline?: "singles" | "doubles";
  amRounds?: number;
  thirdPlace?: boolean;
  /** Left out, the courts stay as they are. */
  courtIds?: number[];
  /** Left out, the scoring stays as it is. */
  scoring?: ScoringChoice;
}

export interface DrawChangeResult {
  carried: number;
  /** Set when results that could not come across were put in the history first. */
  archivedId: string | null;
}

/** What has been played, or is being played, between two entrants who stay themselves all evening. */
/** A result came in while the change was being made. Nothing was written, so it can start again. */
class DrawMoved extends Error {
  constructor() {
    super("Matches kept finishing while the draw was being changed. Nothing has been changed. Try again in a moment.");
  }
}

/** Every finished result, as one string to compare with later. */
async function resultsNow(client: Prisma.TransactionClient): Promise<string> {
  const rows = await client.match.findMany({
    where: { status: "completed" },
    orderBy: { id: "asc" },
    select: { id: true, winnerId: true, player1Id: true, player2Id: true, _count: { select: { points: true } } },
  });
  return JSON.stringify(rows);
}

async function playedSoFar(client: Prisma.TransactionClient): Promise<CarriedMatch[]> {
  const rows = await client.match.findMany({
    where: { OR: [{ status: "completed" }, { points: { some: {} } }] },
    include: { player1: true, player2: true, points: { orderBy: { seq: "asc" } } },
    orderBy: [{ completedAt: "asc" }],
  });
  return rows
    .filter((m) => m.player1 && m.player2)
    .map((m) => ({
      side1: m.player1!.name,
      side2: m.player2!.name,
      winner: m.status !== "completed" ? null : m.winnerId === m.player1Id ? 1 : 2,
      forcedEnd: m.forcedEnd,
      forcedEndReason: m.forcedEndReason,
      startedAt: m.startedAt,
      completedAt: m.completedAt,
      courtId: m.courtSlot === "current" ? m.courtId : null,
      points: m.points.map((p) => ({ slot: p.slot, createdAt: p.createdAt })),
    }));
}

function sameScoring(cfg: Record<keyof ScoringChoice, unknown>, next: ScoringChoice): boolean {
  return (Object.keys(next) as Array<keyof ScoringChoice>).every((k) => cfg[k] === next[k]);
}

/**
 * Draws a running event again as something else.
 *
 * The coach PIN, the social it belongs to, the courts and the scoring all stay
 * unless told otherwise, so nobody has to be handed a new PIN and no screen has
 * to be set up again.
 *
 * Results come across where they still mean something (see ./carry). If any do
 * not, the evening so far goes into the history before the draw is touched. That
 * record is kept out of the club's season table and is not sent to the admin
 * system: it is half a night, and its leader did not win anything.
 */
export async function changeDraw(client: PrismaClient, change: DrawChange): Promise<DrawChangeResult> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await tryChange(client, change);
    } catch (e) {
      if (!(e instanceof DrawMoved) || attempt === 3) throw e;
    }
  }
}

async function tryChange(client: PrismaClient, change: DrawChange): Promise<DrawChangeResult> {
  const cfg = await client.tournamentConfig.findUnique({ where: { id: "default" } });
  if (!cfg || cfg.status === "setup") throw new Error("No tournament is running, so there is no draw to change.");

  const names = change.names.map((n) => n.trim().replace(/\s+/g, " ")).filter(Boolean);
  const twice = names.find((n, i) => names.findIndex((x) => x.toLocaleLowerCase() === n.toLocaleLowerCase()) !== i);
  if (twice) throw new Error(`${twice} is in the list twice. Every entrant needs a name of their own.`);
  const invalid = validateField(change.format, names.length);
  if (invalid) throw new Error(invalid);

  const current: ScoringChoice = {
    bestOfSets: cfg.bestOfSets,
    tiebreakMode: cfg.tiebreakMode as TiebreakMode,
    raceTarget: cfg.raceTarget,
    serveEvery: cfg.serveEvery,
    raceWinBy: cfg.raceWinBy,
    gamesPerSet: cfg.gamesPerSet,
    goldenPoint: cfg.goldenPoint,
  };
  const scoring = change.scoring ?? current;

  // Points are stored as taps and read through the scoring rules, so results can
  // only cross into a draw that is scored the same way.
  const before = await resultsNow(client);
  const finished = (await playedSoFar(client)).filter((m) => m.winner);
  const crossing = takesResults(change.format) && !isRotatingPartners(cfg.format) && sameScoring(current, scoring);
  const keeping = crossing ? countCarried(finished, change.format, names) : 0;

  const archivedId =
    finished.length > keeping
      ? await archiveCurrentTournament(client, undefined, { unfinished: true })
      : null;

  const courts = (await client.court.findMany({ orderBy: { id: "asc" } })).map((c) => c.id);
  const onAir = await client.courtStage.findMany({ where: { stage: "live" } }).catch((e) => {
    if (isMissingTable(e)) return [];
    throw e;
  });

  await seedTournament(client, names, {
    ...scoring,
    pin: cfg.pin,
    format: change.format,
    discipline: change.discipline ?? cfg.discipline,
    amRounds: change.amRounds,
    thirdPlace: change.thirdPlace,
    courtIds: change.courtIds?.length ? change.courtIds : courts,
    socialEventId: cfg.socialEventId,
    socialEventName: cfg.socialEventName,
    socialEntrants: (cfg.socialEntrants ?? null) as never,
    redraw: true,
    carry: async (tx) => {
      // The courts are still playing. Holding the matches makes a point that is
      // on its way in wait, and reading again picks up the ones that have landed.
      // A result that was not there before has not been saved to the history yet.
      await tx.$queryRaw`SELECT "id" FROM "Match" FOR UPDATE`;
      if ((await resultsNow(tx)) !== before) throw new DrawMoved();
      return crossing ? playedSoFar(tx) : [];
    },
  });

  // A match that carried on without stopping keeps its scoreboard.
  for (const stage of onAir) {
    const still = await client.match.findFirst({
      where: { courtId: stage.courtId, courtSlot: "current", status: "in_progress" },
    });
    if (still) {
      await writeCourtStage(client, stage.courtId, { stage: "live", activeMatchId: still.id, coachName: stage.coachName });
    }
  }

  return { carried: keeping, archivedId };
}
