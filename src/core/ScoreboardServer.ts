import * as fs from "fs";
import * as http from "http";
import * as path from "path";
import { Logger } from "../utils/Logger";
import { PlayerStats, RecentGame } from "../types/index";
import { Season, currentSeason } from "./Seasons";

const HTML_PATH = path.resolve(__dirname, "..", "..", "public", "scoreboard.html");

export interface SeasonStats {
	season: Season;
	stats: PlayerStats[];
	recentGames: RecentGame[];
}

// Serves the scoreboard page and its JSON. Table and "10 senaste" are per season:
//   /api/seasons                      → every season, oldest first, and which is current
//   /api/stats[?season=<name>]        → that season's table (default: the current one)
//   /api/games/recent[?season=<name>] → that season's last 10 games
//   /api/stats/today                  → today's table (from 05:00), regardless of season
export class ScoreboardServer {
	private server: http.Server | null = null;
	private seasons: SeasonStats[] = [];
	private todayStats: PlayerStats[] = [];
	private lastUpdated: Date | null = null;

	constructor(private logger: Logger) {}

	start(port: number, host = "127.0.0.1"): void {
		this.server = http.createServer((req, res) => this.handle(req, res));

		this.server.listen(port, host, () => {
			this.logger.info(`Scoreboard: HTTP server at http://${host}:${port}`);
		});

		this.server.on("error", (err: NodeJS.ErrnoException) => {
			if (err.code === "EADDRINUSE") {
				this.logger.warn(`Scoreboard: Port ${port} already in use — scoreboard disabled`);
			} else {
				this.logger.error(`Scoreboard: Server error: ${err.message}`);
			}
		});
	}

	// Exposed for tests: answers one request without a listening server.
	handle(req: { url?: string }, res: http.ServerResponse | any): void {
		const url = new URL(req.url ?? "/", "http://scoreboard");
		const json = (status: number, body: unknown) => {
			res.writeHead(status, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
			res.end(JSON.stringify(body));
		};

		if (url.pathname === "/api/seasons") {
			const current = this.current();
			json(200, {
				seasons: this.seasons.map(({ season: s }) => ({
					name: s.name,
					start: s.start,
					end: Number.isFinite(s.endMs) ? new Date(s.endMs - 1).toISOString() : null,
					current: s === current?.season,
					started: s.startMs <= Date.now(),
				})),
				current: current?.season.name ?? null,
			});
		} else if (url.pathname === "/api/stats" || url.pathname === "/api/games/recent") {
			const name = url.searchParams.get("season");
			const entry = name ? this.seasons.find((s) => s.season.name === name) : this.current();
			if (name && !entry) return json(404, { message: `Unknown season "${name}"`, seasons: this.seasons.map((s) => s.season.name) });
			const season = entry?.season.name ?? null;
			if (url.pathname === "/api/stats") json(200, { season, stats: entry?.stats ?? [], lastUpdated: this.lastUpdated });
			else json(200, { season, games: entry?.recentGames ?? [], lastUpdated: this.lastUpdated });
		} else if (url.pathname === "/api/stats/today") {
			json(200, { stats: this.todayStats, lastUpdated: this.lastUpdated });
		} else {
			res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
			res.end(fs.readFileSync(HTML_PATH, "utf8"));
		}
	}

	updateSeasons(seasons: SeasonStats[]): void {
		this.seasons = seasons;
		this.lastUpdated = new Date();
		this.logger.info(`Scoreboard: Stats updated (${seasons.length} season(s), current: ${this.current()?.season.name ?? "none"})`);
	}

	updateTodayStats(stats: PlayerStats[]): void {
		this.todayStats = stats;
	}

	stop(): void {
		this.server?.close();
		this.server = null;
	}

	// Decided per request, so a season added ahead of time takes over at midnight
	// on its start date without waiting for the next game.
	private current(): SeasonStats | undefined {
		const season = currentSeason(this.seasons.map((s) => s.season));
		return this.seasons.find((s) => s.season === season);
	}
}
