import * as fs from "fs";
import * as path from "path";
import { Logger } from "../utils/Logger";
import { PlayerStats, RecentGame } from "../types/index";

export interface PerPlayerStats {
	eliminations: number;
	eliminated: number;
	oneEighties: number;
	hundredPlus: number;
	highestRound: number;
	busts: number;
}

export interface GameRecord {
	id: string;
	timestamp: number;
	date: string;
	gameMode: string | null;
	players: string[];
	winner: string | null;
	scoliaId?: string;
	perPlayer: Record<string, PerPlayerStats>;
}

// Older seasons stay viewable, so records are kept for years (~300 bytes per game).
const MAX_RECORDS = 50000;
const SAVE_PATH = path.resolve(__dirname, "..", "..", "data", "game-log.json");

// Game records are built entirely from Scolia's GAME_ENDED_STATISTICS payload —
// the authoritative source for players, winner and per-player stats. The only
// thing tracked live is busts, which Scolia doesn't report.
export class GameLog {
	private records: GameRecord[] = [];
	private liveBusts: Record<string, number> = {};

	constructor(
		private logger: Logger,
		private savePath = SAVE_PATH,
	) {
		this.load();
	}

	// Resets live bust tracking for a new game. Player names are not stored —
	// at game start they can still be the previous game's.
	startGame(): void {
		this.liveBusts = {};
	}

	recordBust(player: string): void {
		this.liveBusts[player] = (this.liveBusts[player] ?? 0) + 1;
	}

	// Called when API::GAME::GAME_ENDED_STATISTICS arrives via WS proxy.
	// Returns the stored record, or null when the game was not recorded.
	recordGame(payload: any): GameRecord | null {
		const game = payload?.game ?? payload;
		if (!game?._id) {
			this.logger.warn("GameLog: GAME_ENDED_STATISTICS without game id — not recorded");
			return null;
		}
		if (game.isAborted) {
			this.logger.info(`GameLog: game ${game._id} was aborted — not recorded`);
			this.liveBusts = {};
			return null;
		}

		const scoliaId: string = game._id;
		const idToNick: Record<string, string> = {};
		for (const p of game.participants ?? []) {
			if (p._id && p.nickname) idToNick[p._id] = p.nickname;
		}
		const nicks = Object.values(idToNick);

		// Guests have no nickname in participants — add a placeholder per guest so
		// guest games stay excluded from VIP stats.
		const totalPlayers: number = game.playerNumber ?? game.configuration?.playerNr ?? nicks.length;
		const guests = Math.max(0, totalPlayers - nicks.length);
		const players = [...nicks, ...Array.from({ length: guests }, (_, i) => `Guest ${i + 1}`)];

		const winnerIds: string[] = game.winnerIds ?? game.history?.winnerPlayerUserIds ?? [];
		const winner = winnerIds.map((id) => idToNick[id]).filter(Boolean)[0] ?? null;

		const roundStats = this.computeRoundStats(game.history, idToNick);
		const statsByUserId: Record<string, any> = {};
		for (const ps of game.statistics ?? []) {
			if (ps.userId) statsByUserId[ps.userId] = ps.statistics ?? {};
		}

		const perPlayer: Record<string, PerPlayerStats> = {};
		for (const [id, nick] of Object.entries(idToNick)) {
			const st = statsByUserId[id] ?? {};
			const rs = roundStats[id] ?? { oneEighties: 0, hundredPlus: 0, highestRound: 0 };
			perPlayer[nick] = {
				eliminations: st.eliminations ?? 0,
				eliminated:   st.eliminated ?? 0,
				oneEighties:  st["180"] ?? rs.oneEighties,
				hundredPlus:  rs.hundredPlus,
				highestRound: rs.highestRound,
				busts:        this.liveBusts[nick] ?? 0,
			};
		}

		const startMs = Date.parse(game.startTime);
		const timestamp = Number.isFinite(startMs) ? startMs : Date.now();
		const record: GameRecord = {
			id: scoliaId,
			timestamp,
			date: new Date(timestamp).toLocaleString("sv-SE", { timeZone: "Europe/Stockholm" }),
			gameMode: game.type ?? null,
			players,
			winner,
			scoliaId,
			perPlayer,
		};

		// Same game reported twice — replace instead of duplicating
		const existing = this.records.findIndex((r) => r.scoliaId === scoliaId);
		if (existing >= 0) this.records[existing] = record;
		else this.records.push(record);
		if (this.records.length > MAX_RECORDS) this.records = this.records.slice(-MAX_RECORDS);

		this.liveBusts = {};
		this.logger.info(
			`GameLog: recorded ${record.gameMode ?? "game"} (${players.join(", ")}), winner: ${winner ?? "none"}, scoliaId: ${scoliaId} (${this.records.length} records total)`,
		);
		this.save();
		return record;
	}

	// Games that count: a winner, only VIP players, at least vipMinPlayers of them,
	// started in [fromMs, toMs) — a season, "today", or the part after a history export.
	private qualifyingRecords(vipPlayers: string[], vipMinPlayers: number, fromMs = 0, toMs = Infinity): GameRecord[] {
		return this.records.filter(
			(r) =>
				r.winner !== null &&
				r.players.every((p) => vipPlayers.includes(p)) &&
				r.players.length >= vipMinPlayers &&
				r.timestamp >= fromMs &&
				r.timestamp < toMs,
		);
	}

	// Latest qualifying games, oldest first — feeds the scoreboard's "10 senaste" chart
	getRecentGames(vipPlayers: string[], vipMinPlayers: number, limit = 10, fromMs = 0, toMs = Infinity): RecentGame[] {
		return this.qualifyingRecords(vipPlayers, vipMinPlayers, fromMs, toMs)
			.sort((a, b) => a.timestamp - b.timestamp)
			.slice(-limit)
			.map((r) => ({ timestamp: r.timestamp, players: r.players, winner: r.winner as string }));
	}

	getPlayerStats(vipPlayers: string[], vipMinPlayers: number, fromMs = 0, toMs = Infinity): PlayerStats[] {
		const qualifying = this.qualifyingRecords(vipPlayers, vipMinPlayers, fromMs, toMs);
		return vipPlayers.map((nick) => {
			const myGames = qualifying.filter((r) => r.players.includes(nick));
			const wins = myGames.filter((r) => r.winner === nick).length;
			const gamesPlayed = myGames.length;
			const eliminations = myGames.reduce((s, r) => s + (r.perPlayer[nick]?.eliminations ?? 0), 0);
			const eliminated = myGames.reduce((s, r) => s + (r.perPlayer[nick]?.eliminated ?? 0), 0);
			const oneEighties = myGames.reduce((s, r) => s + (r.perPlayer[nick]?.oneEighties ?? 0), 0);
			const hundredPlus = myGames.reduce((s, r) => s + (r.perPlayer[nick]?.hundredPlus ?? 0), 0);
			const highestRound = myGames.reduce((s, r) => Math.max(s, r.perPlayer[nick]?.highestRound ?? 0), 0);
			const busts = myGames.reduce((s, r) => s + (r.perPlayer[nick]?.busts ?? 0), 0);
			return {
				nickname: nick,
				gamesPlayed,
				wins,
				winPct: gamesPlayed > 0 ? Math.round((wins / gamesPlayed) * 100) : 0,
				eliminations,
				eliminated,
				oneEighties,
				hundredPlus,
				highestRound,
				busts,
				highestCheckout: 0,
			};
		});
	}

	private computeRoundStats(history: any, idToNick: Record<string, string>): Record<string, { oneEighties: number; hundredPlus: number; highestRound: number }> {
		const result: Record<string, { oneEighties: number; hundredPlus: number; highestRound: number }> = {};
		for (const set of history?.sets ?? []) {
			for (const leg of set.legs ?? []) {
				for (const round of leg.rounds ?? []) {
					for (const visit of round) {
						const userId: string = visit.userId;
						if (!userId || !idToNick[userId]) continue;
						if (!result[userId]) result[userId] = { oneEighties: 0, hundredPlus: 0, highestRound: 0 };
						const score = (visit.throwTriplet ?? []).reduce(
							(s: number, d: any) => s + this.sectorScore(d.sector), 0,
						);
						if (score === 180) result[userId].oneEighties++;
						if (score >= 100) result[userId].hundredPlus++;
						if (score > result[userId].highestRound) result[userId].highestRound = score;
					}
				}
			}
		}
		return result;
	}

	private sectorScore(sector: string): number {
		const s = String(sector ?? "").toUpperCase().trim();
		if (s === "BULL" || s === "50") return 50;
		if (s === "25" || s === "S25") return 25;
		const m = s.match(/^([SDT])(\d+)$/);
		if (!m) return 0;
		const mult: Record<string, number> = { S: 1, D: 2, T: 3 };
		return (mult[m[1]] ?? 0) * parseInt(m[2], 10);
	}

	private load(): void {
		try {
			if (fs.existsSync(this.savePath)) {
				const raw = JSON.parse(fs.readFileSync(this.savePath, "utf8"));
				this.records = Array.isArray(raw) ? raw : [];
				this.logger.info(`GameLog: loaded ${this.records.length} records from disk`);
			}
		} catch (err) {
			this.logger.warn(`GameLog: failed to load ${this.savePath}: ${err}`);
		}
	}

	private save(): void {
		try {
			fs.writeFileSync(this.savePath, JSON.stringify(this.records, null, 2), "utf8");
		} catch (err) {
			this.logger.warn(`GameLog: failed to save: ${err}`);
		}
	}
}
