import type { Prisma, PrismaClient } from "@prisma/client";
import { generateSkeleton } from "./skeleton";
import { generateRoundRobin } from "./roundRobin";
import { generateTwoGroup } from "./twoGroup";
import { generateAmericano, playersPerRound } from "./americano";
import { pairByRank } from "./mexicano";
import { openingLadder } from "./kingCourt";
import { generateTeamAmericano, teamOf } from "./teamAmericano";
import { generateMixicano, groupOf } from "./mixicano";
import { OPENING_INDICES } from "./winnerCourt";
import { groupOf as mixedGroupOf, openingRound as mixedOpeningRound } from "./mixedMexicano";
import { generateMixedTeamAmericano, pairGroupOf, teamOf as mixedTeamOf } from "./mixedTeamAmericano";
import { rebalanceCourts, DEFAULT_COURT_IDS } from "./courts";
import { TiebreakMode, TournamentFormat, isRotatingPartners } from "../types";
import { defaultRoundsFor, validateField } from "./formats";
import { resetV2State } from "../v2/reset";
import { resolveMembers } from "../members";
import { meetingKey, type CarriedMatch } from "./carry";
import { getScoringConfig } from "./config";
import { ensureDecider } from "./decider";
import { ensureSemifinals } from "./qualify";

export type { TournamentFormat };

export interface SeedOptions {
  bestOfSets: number;
  tiebreakMode: TiebreakMode;
  /** Points target for the race formats. 0/undefined = the historical default. */
  raceTarget?: number;
  /** Serve changes hands every N points in a race. 0/undefined = the house default of 4. */
  serveEvery?: number;
  /** Margin needed to take a race: 0/1 = sudden death at the target, 2 = win by two. */
  raceWinBy?: number;
  /** Set play only: games needed to take a set. 0/undefined = the standard six. */
  gamesPerSet?: number;
  /** Set play only: no deuce — at 40-40 the next point takes the game. */
  goldenPoint?: boolean;
  pin: string;
  format?: TournamentFormat;
  discipline?: string;
  /** Americano only: how many rounds of rotating partners to schedule. */
  amRounds?: number;
  /** Court numbers this tournament runs on, e.g. [1,2] or [2,3,4]. */
  courtIds?: number[];
  /** Two groups only: draw a third-place play-off between the beaten semifinalists. */
  thirdPlace?: boolean;
  /**
   * The social in the club admin system this draw belongs to, when the
   * organiser picked one on the setup page.
   *
   * Carried so the night's results can be handed back to that social when
   * they are archived. Always written, including as null: a draw seeded
   * without a social must clear whatever the last one left behind, or
   * tonight's results are filed against last week's event.
   */
  socialEventId?: string | null;
  socialEventName?: string | null;
  /**
   * The registered entrants as the admin system gave them, `[{name, memberId}]`.
   * Kept so the results can name real members at the end of the night without
   * needing that system to be reachable again.
   */
  socialEntrants?: { name: string; memberId: string | null }[] | null;
  /**
   * Draw again over an event that is already running (see ./drawChange).
   *
   * Without it a running event refuses to be seeded, which is what stops a second
   * organiser pressing Start on a night that is under way.
   */
  redraw?: boolean;
  /**
   * Results from the draw being replaced, for the meetings this one also has.
   *
   * Asked for inside the transaction, just before the old draw is deleted, so a
   * point scored a moment earlier is not lost between the reading and the wiping.
   */
  carry?: (tx: Prisma.TransactionClient) => Promise<CarriedMatch[]>;
}

/** Writes earlier results into the meetings of the new draw that already happened. */
async function carryResults(tx: Prisma.TransactionClient, carry: CarriedMatch[]): Promise<void> {
  const rows = await tx.match.findMany({
    where: { player1Id: { not: null }, player2Id: { not: null } },
    include: { player1: true, player2: true },
  });
  const open = new Map(rows.map((m) => [meetingKey(m.player1!.name, m.player2!.name), m]));
  const courts = new Set((await tx.court.findMany()).map((c) => c.id));

  for (const old of carry) {
    const key = meetingKey(old.side1, old.side2);
    const m = open.get(key);
    if (!m) continue;
    // One result per meeting: a play-off between two who had already met in the
    // group belongs to a table that no longer exists.
    open.delete(key);

    const turned = meetingKey(old.side1, "") !== meetingKey(m.player1!.name, "");
    const slot = (s: number) => (turned ? 3 - s : s);
    await tx.pointEvent.createMany({
      data: old.points.map((p, i) => ({ matchId: m.id, seq: i + 1, slot: slot(p.slot), createdAt: p.createdAt })),
    });
    const onCourt = !old.winner && old.courtId !== null && courts.has(old.courtId);
    await tx.match.update({
      where: { id: m.id },
      data: {
        startedAt: old.startedAt,
        ...(old.winner
          ? {
              status: "completed",
              winnerId: slot(old.winner) === 1 ? m.player1Id : m.player2Id,
              loserId: slot(old.winner) === 1 ? m.player2Id : m.player1Id,
              forcedEnd: old.forcedEnd,
              forcedEndReason: old.forcedEndReason,
              completedAt: old.completedAt,
            }
          : onCourt
          ? { status: "in_progress", courtId: old.courtId, courtSlot: "current" }
          : {}),
      },
    });
  }

  const config = await getScoringConfig(tx);
  await ensureDecider(tx, config);
  await ensureSemifinals(tx, config);
}

export async function seedTournament(client: PrismaClient, names: string[], opts: SeedOptions) {
  const format: TournamentFormat = opts.format ?? "compass";
  const trimmed = names.map((n) => n.trim()).filter(Boolean);
  // One validator per format, declared in ./formats — the form, the API and
  // this all read the same rule and print the same sentence.
  const invalid = validateField(format, trimmed.length);
  if (invalid) throw new Error(invalid);

  // An entrant is a person only where the field is made of people. A doubles
  // compass draw enters "Alpha/Bravo" as one row, and recording that as a
  // member of the club would list pairs among the players. Same rule the setup
  // form uses to decide whether to call a row a Player or a Team.
  const peopleNotPairs = isRotatingPartners(format) || opts.discipline === "singles";

  // Resolved before the transaction rather than inside it. On a database where
  // the members table has not been created yet the statement fails, and a
  // failed statement inside a transaction poisons the whole thing — which would
  // mean no draw could be seeded at all. Out here it degrades to a list of
  // nulls and the evening runs exactly as it did before members existed.
  const memberIds = peopleNotPairs ? await resolveMembers(client, trimmed) : trimmed.map(() => null);

  const rotating = isRotatingPartners(format);
  const amRounds = rotating ? opts.amRounds || defaultRoundsFor(format, trimmed.length) : 0;

  return client.$transaction(
    async (tx) => {
      const existing = await tx.tournamentConfig.findUnique({ where: { id: "default" } });
      if (existing && existing.status !== "setup" && !opts.redraw) {
        throw new Error("Tournament already started — cannot re-seed");
      }

      const carry = (await opts.carry?.(tx)) ?? [];

      await tx.pointEvent.deleteMany({});
      await tx.match.deleteMany({});
      await tx.player.deleteMany({});
      // Wipe stale court rows too — a prior tournament may have used a different court count.
      await tx.court.deleteMany({});
      // ...and the v2 screen state, or the court TVs open on the previous
      // event's awards ceremony instead of tonight's first match.
      await resetV2State(tx);

      const players = [];
      for (let i = 0; i < trimmed.length; i++) {
        // Both two-group formats record which half of the entry list a player
        // came from; everywhere else there are no groups and team stays 0.
        const team =
          format === "mixed-team-americano"
            ? mixedTeamOf(i, trimmed.length)
            : format === "team-americano"
            ? teamOf(i, trimmed.length)
            : format === "mixicano"
            ? groupOf(i, trimmed.length)
            : format === "mixed-mexicano" || format === "mixed-americano"
            ? mixedGroupOf(i, trimmed.length)
            : 0;
        // Only the mixed team americano needs a second division: which half of
        // your own side you are allowed to partner across.
        const pairGroup = format === "mixed-team-americano" ? pairGroupOf(i, trimmed.length) : 0;
        players.push(await tx.player.create({ data: { name: trimmed[i], seed: i, team, pairGroup, memberId: memberIds[i] } }));
      }

      const courtIds = opts.courtIds?.length ? [...new Set(opts.courtIds)].sort((a, b) => a - b) : DEFAULT_COURT_IDS;
      for (const courtId of courtIds) {
        await tx.court.upsert({
          where: { id: courtId },
          update: {},
          create: { id: courtId, label: `Court ${courtId}` },
        });
      }

      // The rotating-partner formats have no bracket to wire — just rounds of
      // four-player matches. Only round 1 is playable either way, so the
      // evening runs in the order the format intends rather than the court
      // queue pulling a later round forward because those players are free
      // (see `openNextRotatingRound`).
      if (rotating) {
        // An americano's whole rotation is drawn now and held back. The other
        // two can only know round 1: a mexicano's later rounds come from the
        // standings and king of the court's from who won on each rung, neither
        // of which exists until the night is under way.
        const round1 =
          // A mixed americano IS an americano — the groups change how it is
          // ranked and read, never how it is drawn.
          format === "americano" || format === "mixed-americano"
            ? generateAmericano(players.length, amRounds).matches
            : format === "team-americano"
            ? generateTeamAmericano(players.length, amRounds)
            : format === "mixicano"
            ? generateMixicano(players.length, amRounds)
            : format === "mixed-team-americano"
            ? generateMixedTeamAmericano(players.length, amRounds)
            : format === "winner-court"
            ? // Only the opening match is known: every later one depends on who
              // held the court and who is next off the queue.
              [{ round: 1, posIndex: 0, ...OPENING_INDICES }]
            : format === "mixed-mexicano"
            ? // Round 1 off the entry order within each group; later rounds are
              // redrawn from the standings.
              mixedOpeningRound(trimmed.length).map((p) => ({ round: 1, ...p }))
            : format === "king-court"
            ? // posIndex is the rung: 0 is the king court.
              openingLadder(trimmed.length).map((r) => ({ round: 1, posIndex: r.level, team1: r.team1, team2: r.team2 }))
            : pairByRank(playersPerRound(players.length)).map((p) => ({ ...p, round: 1 }));

        for (const m of round1) {
          const firstRound = m.round === 1;
          await tx.match.create({
            data: {
              bracket: "AM",
              round: m.round,
              posIndex: m.posIndex,
              player1Id: players[m.team1[0]].id,
              player1PartnerId: players[m.team1[1]].id,
              player2Id: players[m.team2[0]].id,
              player2PartnerId: players[m.team2[1]].id,
              status: firstRound ? "ready" : "pending",
              readyAt: firstRound ? new Date() : null,
            },
          });
        }
        await seedConfig(tx);
        await rebalanceCourts(tx);
        return;
      }

      const nodes =
        format === "compass"
          ? generateSkeleton(players.map((p) => p.id))
          : format === "two-group"
          ? generateTwoGroup(players.length, opts.thirdPlace === true)
          : generateRoundRobin(players.length);
      const keyToId = new Map<string, string>();

      for (const node of nodes) {
        const data: Record<string, unknown> = {
          bracket: node.bracket,
          round: node.round,
          posIndex: node.posIndex,
          isBracketFinal: node.isBracketFinal,
          status: "pending",
        };
        if (node.initialPlayerSeeds) {
          data.player1Id = players[node.initialPlayerSeeds[0]].id;
          data.player2Id = players[node.initialPlayerSeeds[1]].id;
          data.status = "ready";
          data.readyAt = new Date();
        }
        const row = await tx.match.create({ data: data as never });
        keyToId.set(node.key, row.id);
      }

      for (const node of nodes) {
        const data: Record<string, unknown> = {};
        if (node.feedWinnerKey) {
          data.feedWinnerMatchId = keyToId.get(node.feedWinnerKey);
          data.feedWinnerSlot = node.feedWinnerSlot;
        }
        if (node.feedLoserKey) {
          data.feedLoserMatchId = keyToId.get(node.feedLoserKey);
          data.feedLoserSlot = node.feedLoserSlot;
        }
        if (Object.keys(data).length > 0) {
          await tx.match.update({ where: { id: keyToId.get(node.key)! }, data: data as never });
        }
      }

      // Shared by both paths above; americano returns early, having no feed wiring.
      async function seedConfig(tx2: typeof tx) {
        await tx2.tournamentConfig.upsert({
          where: { id: "default" },
          update: {
            status: "active",
            format,
            discipline: opts.discipline === "singles" ? "singles" : "doubles",
            bestOfSets: opts.bestOfSets,
            tiebreakMode: opts.tiebreakMode,
            raceTarget: opts.raceTarget ?? 0,
            serveEvery: opts.serveEvery ?? 0,
            raceWinBy: opts.raceWinBy ?? 0,
            gamesPerSet: opts.gamesPerSet ?? 0,
            goldenPoint: opts.goldenPoint ?? false,
            amRounds,
            pin: opts.pin,
            socialEventId: opts.socialEventId ?? null,
            socialEventName: opts.socialEventName ?? null,
            socialEntrants: (opts.socialEntrants ?? null) as never,
            startedAt: new Date(),
          },
          create: {
            id: "default",
            status: "active",
            format,
            discipline: opts.discipline === "singles" ? "singles" : "doubles",
            bestOfSets: opts.bestOfSets,
            tiebreakMode: opts.tiebreakMode,
            raceTarget: opts.raceTarget ?? 0,
            serveEvery: opts.serveEvery ?? 0,
            raceWinBy: opts.raceWinBy ?? 0,
            gamesPerSet: opts.gamesPerSet ?? 0,
            goldenPoint: opts.goldenPoint ?? false,
            amRounds,
            pin: opts.pin,
            socialEventId: opts.socialEventId ?? null,
            socialEventName: opts.socialEventName ?? null,
            socialEntrants: (opts.socialEntrants ?? null) as never,
            startedAt: new Date(),
          },
        });
      }

      await seedConfig(tx);
      if (carry.length) await carryResults(tx, carry);

      await rebalanceCourts(tx);
    },
    // Replacing a running event deletes an evening of points first.
    { maxWait: 10_000, timeout: opts.redraw ? 40_000 : 20_000 }
  );
}
