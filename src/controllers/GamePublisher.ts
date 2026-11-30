import * as fs from "fs";
import * as path from "path";
import { Logger } from "../utils/Logger";
import { GamePushConfig } from "../types/index";
import { GameRecord, PerPlayerStats } from "../core/GameLog";

const OUTBOX_DIR = path.resolve(__dirname, "..", "..", "data", "game-outbox");
const ARCHIVE_DIR = path.resolve(__dirname, "..", "..", "data", "game-archive");
export const GAME_FORMAT = "scolia-dart-game/1";

export interface GameSummary {
	startTime: string;
	gameMode: string | null;
	players: string[];
	winner: string | null;
	perPlayer: Record<string, Partial<PerPlayerStats>>;
	source?: "scolia-history" | "game-log"; // set on backfilled games, which have no darts
}

// Replies that will never succeed on retry — the game is parked in rejected/
// instead of blocking the queue. Everything else (401, 404, 5xx, network) is
// retried, so a missing token or an endpoint that isn't deployed yet loses nothing.
const PERMANENT_FAILURES = new Set([400, 413, 415, 422]);

// Pushes every finished game (full Scolia payload + our summary) to the stats
// receiver. Games are queued as files in data/game-outbox/ first, so nothing is
// lost while the receiver is down, unconfigured or the app restarts. Sends one
// game at a time, oldest first. Never throws, never awaited by game handling.
// Every game is also kept in data/game-archive/ — the local copy of all darts.
export class GamePublisher {
	private enabled: boolean;
	private canSend: boolean;
	private url: string;
	private token: string;
	private timeoutMs: number;
	private retryIntervalMs: number;
	private retryTimer: NodeJS.Timeout | null = null;
	private flushing: Promise<number> | null = null;
	private flushAgain = false;

	constructor(
		config: GamePushConfig | undefined,
		private logger: Logger,
		private outboxDir = OUTBOX_DIR,
		private archiveDir = ARCHIVE_DIR,
	) {
		this.enabled = !!config?.enabled;
		this.url = config?.url ?? "";
		this.token = config?.token ?? "";
		this.canSend = this.enabled && !!(this.url && this.token);
		this.timeoutMs = config?.timeoutMs ?? 15000;
		this.retryIntervalMs = config?.retryIntervalMs ?? 300000;
		if (this.enabled && !this.canSend) {
			this.logger.info("GamePush: url/token missing in config.secrets.json — games are queued in data/game-outbox/ but not sent");
		}
	}

	// Sends whatever is queued from earlier runs, then retries on an interval.
	start(): void {
		if (!this.canSend) return;
		this.flush();
		this.retryTimer = setInterval(() => this.flush(), this.retryIntervalMs);
	}

	enqueue(record: GameRecord, payload: any): void {
		if (!this.enabled) return;
		const summary: GameSummary = {
			startTime: new Date(record.timestamp).toISOString(),
			gameMode: record.gameMode,
			players: record.players,
			winner: record.winner,
			perPlayer: record.perPlayer,
		};
		const { name, json } = this.build(record.id, record.timestamp, summary, payload);
		if (!this.writeAtomic(this.archiveDir, name, json)) this.logger.warn(`GamePush: failed to archive game ${record.id}`);
		if (!this.writeAtomic(this.outboxDir, name, json)) {
			this.logger.warn(`GamePush: failed to queue game ${record.id}`);
			return;
		}
		this.flush();
	}

	// Queues an older game that only has a summary (no darts), for the one-time
	// backfill. Not archived — the archive is the local copy of games with darts.
	// Not flushed here: the running app sends it on its next retry or restart.
	queueWithoutDarts(scoliaId: string, timestamp: number, summary: GameSummary): boolean {
		if (!this.enabled) return false;
		const { name, json } = this.build(scoliaId, timestamp, summary);
		return this.writeAtomic(this.outboxDir, name, json);
	}

	private build(scoliaId: string, timestamp: number, summary: GameSummary, payload?: any): { name: string; json: string } {
		const body = { format: GAME_FORMAT, scoliaId, queuedAt: new Date().toISOString(), summary, ...(payload ? { payload } : {}) };
		// Timestamp prefix keeps files in play order; same game twice overwrites
		return { name: `${timestamp}-${scoliaId.replace(/[^\w-]/g, "")}.json`, json: JSON.stringify(body) };
	}

	// Sends queued games oldest first and stops at the first retryable failure.
	// Resolves to the number of games sent; concurrent calls share one run.
	flush(): Promise<number> {
		if (!this.canSend) return Promise.resolve(0);
		if (this.flushing) {
			this.flushAgain = true;
			return this.flushing;
		}
		this.flushing = (async () => {
			let sent = 0;
			do {
				this.flushAgain = false;
				for (const file of this.queuedFiles()) {
					const result = await this.send(file);
					if (result === "retry") return sent;
					if (result === "sent") sent++;
				}
			} while (this.flushAgain);
			return sent;
		})().finally(() => {
			this.flushing = null;
		});
		return this.flushing;
	}

	stop(): void {
		if (this.retryTimer) clearInterval(this.retryTimer);
		this.retryTimer = null;
	}

	private writeAtomic(dir: string, name: string, json: string): boolean {
		try {
			fs.mkdirSync(dir, { recursive: true });
			const file = path.join(dir, name);
			fs.writeFileSync(`${file}.tmp`, json, "utf8");
			fs.renameSync(`${file}.tmp`, file);
			return true;
		} catch (err) {
			this.logger.warn(`GamePush: write to ${dir} failed: ${err}`);
			return false;
		}
	}

	private queuedFiles(): string[] {
		try {
			return fs.readdirSync(this.outboxDir).filter((f) => f.endsWith(".json")).sort();
		} catch {
			return [];
		}
	}

	private async send(file: string): Promise<"sent" | "rejected" | "retry"> {
		const filePath = path.join(this.outboxDir, file);
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), this.timeoutMs);
		try {
			const body = fs.readFileSync(filePath, "utf8");
			const res = await fetch(this.url, {
				method: "POST",
				headers: { "Content-Type": "application/json", "X-Dart-Token": this.token },
				body,
				signal: controller.signal,
				// A redirect would turn the POST into a GET, and a 200 from that page would
				// drop the game from the queue unsaved. Treat it as a failure and retry instead.
				redirect: "manual",
			});
			if (res.ok) {
				fs.unlinkSync(filePath);
				this.logger.info(`GamePush: sent ${file}`);
				return "sent";
			}
			if (PERMANENT_FAILURES.has(res.status)) {
				fs.mkdirSync(path.join(this.outboxDir, "rejected"), { recursive: true });
				fs.renameSync(filePath, path.join(this.outboxDir, "rejected", file));
				this.logger.warn(`GamePush: ${file} rejected (${res.status}) — moved to data/game-outbox/rejected/`);
				return "rejected";
			}
			if (res.status >= 300 && res.status < 400) {
				this.logger.warn(`GamePush: receiver redirected (${res.status} → ${res.headers?.get("location")}) — check gamePush.url, retrying later`);
				return "retry";
			}
			this.logger.warn(`GamePush: receiver replied ${res.status} — retrying later`);
			return "retry";
		} catch (err: any) {
			this.logger.warn(`GamePush: send failed (${err?.message}) — retrying later`);
			return "retry";
		} finally {
			clearTimeout(timer);
		}
	}
}
