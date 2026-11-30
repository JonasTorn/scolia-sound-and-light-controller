import { resolveSeasons, currentSeason } from "../../src/core/Seasons";
import { ScoreboardServer } from "../../src/core/ScoreboardServer";

const local = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min).getTime();

describe("resolveSeasons", () => {
	const seasons = resolveSeasons({
		enabled: true,
		seasons: [
			{ name: "2027", start: "2027-01-01" },
			{ name: "2026", start: "2026-08-10" },
		],
	});

	it("sorts seasons and ends each one where the next starts", () => {
		expect(seasons.map((s) => s.name)).toEqual(["2026", "2027"]);
		expect(seasons[0].startMs).toBe(local(2026, 8, 10));
		expect(seasons[0].endMs).toBe(local(2027, 1, 1));
		expect(seasons[1].endMs).toBe(Infinity);
	});

	it("switches at local midnight on New Year", () => {
		expect(currentSeason(seasons, local(2026, 12, 31, 23, 59))?.name).toBe("2026");
		expect(currentSeason(seasons, local(2027, 1, 1, 0, 0))?.name).toBe("2027");
		expect(currentSeason(seasons, local(2027, 6, 1))?.name).toBe("2027");
	});

	it("falls back to the first season before any has started", () => {
		expect(currentSeason(seasons, local(2026, 1, 1))?.name).toBe("2026");
	});

	it("falls back to the old seasonStartDate, then to one open season", () => {
		expect(resolveSeasons({ enabled: true, seasonStartDate: "2026-08-10" })).toEqual([
			{ name: "2026", start: "2026-08-10", startMs: local(2026, 8, 10), endMs: Infinity },
		]);
		expect(resolveSeasons(undefined)).toHaveLength(1);
		expect(resolveSeasons(undefined)[0].endMs).toBe(Infinity);
	});
});

describe("ScoreboardServer season API", () => {
	const logger: any = { info: () => {}, warn: () => {}, error: () => {} };
	const seasons = resolveSeasons({
		enabled: true,
		seasons: [
			{ name: "2025", start: "2025-01-01" },
			{ name: "2026", start: "2026-01-01" },
			{ name: "2999", start: "2999-01-01" },
		],
	});
	const stat = (nick: string, wins: number): any => ({ nickname: nick, wins, gamesPlayed: wins });
	const server = new ScoreboardServer(logger);
	server.updateSeasons(
		seasons.map((season, i) => ({
			season,
			stats: [stat("Laser", i + 1)],
			recentGames: [{ timestamp: season.startMs, players: ["Laser"], winner: "Laser" }],
		})),
	);

	const get = (url: string) => {
		const res: any = { status: 0, body: "", writeHead(s: number) { this.status = s; }, end(b: string) { this.body = b; } };
		server.handle({ url }, res);
		return { status: res.status, body: JSON.parse(res.body) };
	};

	it("serves the current season by default", () => {
		expect(get("/api/stats").body).toMatchObject({ season: "2026", stats: [{ nickname: "Laser", wins: 2 }] });
		expect(get("/api/games/recent").body.season).toBe("2026");
	});

	it("serves an older season on request", () => {
		expect(get("/api/stats?season=2025").body).toMatchObject({ season: "2025", stats: [{ wins: 1 }] });
		expect(get("/api/games/recent?season=2025").body.games[0].timestamp).toBe(seasons[0].startMs);
	});

	it("answers 404 for an unknown season", () => {
		expect(get("/api/stats?season=1999").status).toBe(404);
	});

	it("lists the seasons with the current one marked", () => {
		const body = get("/api/seasons").body;
		expect(body.current).toBe("2026");
		expect(body.seasons.map((s: any) => [s.name, s.current, s.started])).toEqual([
			["2025", false, true],
			["2026", true, true],
			["2999", false, false],
		]);
		expect(body.seasons[2].end).toBeNull();
	});
});
