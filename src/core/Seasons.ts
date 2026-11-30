import { ScoreboardConfig } from "../types/index";

export interface Season {
	name: string;
	start: string;        // "YYYY-MM-DD", from config
	startMs: number;      // local midnight on the start date (inclusive)
	endMs: number;        // next season's startMs (exclusive), Infinity for the last one
}

// Seasons from scoreboard.seasons, oldest first. Each season runs until the next
// one starts, so a future season can be added ahead of time and takes over at
// midnight on its start date. Falls back to the older single seasonStartDate,
// and to one open-ended season when neither is set.
export function resolveSeasons(sb?: ScoreboardConfig): Season[] {
	const configured = sb?.seasons?.length
		? sb.seasons
		: [{ name: sb?.seasonStartDate?.slice(0, 4) ?? "Alla", start: sb?.seasonStartDate ?? "2020-01-01" }];
	const sorted = configured
		.map((s) => ({ name: s.name, start: s.start, startMs: localMidnight(s.start) }))
		.filter((s) => Number.isFinite(s.startMs))
		.sort((a, b) => a.startMs - b.startMs);
	return sorted.map((s, i) => ({ ...s, endMs: sorted[i + 1]?.startMs ?? Infinity }));
}

// The season that contains nowMs, or the first one if nowMs is before all of them.
export function currentSeason(seasons: Season[], nowMs = Date.now()): Season | null {
	return seasons.find((s) => nowMs >= s.startMs && nowMs < s.endMs) ?? seasons[0] ?? null;
}

// "2027-01-01" → midnight in the machine's local time (Swedish time on MadrixPC),
// not UTC, so a game at 23:30 on New Year's Eve still counts in the old season.
function localMidnight(date: string): number {
	const [y, m, d] = date.split("-").map(Number);
	if (!y || !m || !d) return NaN;
	return new Date(y, m - 1, d).getTime();
}
