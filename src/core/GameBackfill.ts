import { GameSummary } from "../controllers/GamePublisher";
import { GameRecord } from "./GameLog";
import { HistoryFile } from "./HistoryStore";

export interface BackfillGame {
	scoliaId: string;
	timestamp: number;
	summary: GameSummary;
}

// Older games that predate data/game-archive/ and so were never pushed. Picks the
// same games the scoreboard counts: every game in the history export, plus the
// game-log games after the export (earlier ones are already in the export).
// Games already in the archive (sent with darts) are left out. All games are
// returned unfiltered — the receiver decides what counts.
export function buildBackfill(
	history: HistoryFile | null,
	records: GameRecord[],
	archivedIds: Set<string>,
): BackfillGame[] {
	const games: BackfillGame[] = [];
	const cutoffMs = history ? Date.parse(history.fetchedAt) : 0;

	for (const g of history?.games ?? []) {
		if (archivedIds.has(g._id)) continue;
		const perPlayer: GameSummary["perPlayer"] = {};
		for (const [nick, p] of Object.entries(g.perPlayer ?? {})) {
			// No busts: the export doesn't have them
			perPlayer[nick] = {
				eliminations: p.eliminations,
				eliminated: p.eliminated,
				oneEighties: p.oneEighties,
				hundredPlus: p.hundredPlus,
				highestRound: p.highestRound,
			};
		}
		const timestamp = Date.parse(g.startTime);
		games.push({
			scoliaId: g._id,
			timestamp,
			summary: {
				startTime: new Date(timestamp).toISOString(),
				gameMode: g.type ?? null,
				players: g.players,
				winner: Object.entries(g.perPlayer ?? {}).find(([, p]) => p.won)?.[0] ?? null,
				perPlayer,
				source: "scolia-history",
			},
		});
	}

	for (const r of records) {
		if (r.timestamp <= cutoffMs) continue;
		// Records from before 2026-10-01 have no scoliaId; their own id is unique and stable
		const scoliaId = r.scoliaId ?? r.id;
		if (archivedIds.has(scoliaId)) continue;
		games.push({
			scoliaId,
			timestamp: r.timestamp,
			summary: {
				startTime: new Date(r.timestamp).toISOString(),
				gameMode: r.gameMode,
				players: r.players,
				winner: r.winner,
				perPlayer: r.perPlayer,
				source: "game-log",
			},
		});
	}

	return games.sort((a, b) => a.timestamp - b.timestamp);
}
