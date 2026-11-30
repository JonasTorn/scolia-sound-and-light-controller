import * as path from "path";
import * as WebSocket from "ws";
import { Logger, LoggerConfig } from "./utils/Logger";
import { ConfigManager } from "./core/ConfigManager";
import { GameState } from "./core/GameState";
import { EventOrchestrator } from "./core/EventOrchestrator";
import { ScoreboardServer, SeasonStats } from "./core/ScoreboardServer";
import { resolveSeasons, currentSeason, Season } from "./core/Seasons";
import { GameLog } from "./core/GameLog";
import { HistoryStore } from "./core/HistoryStore";
import { LightSharkController } from "./controllers/LightSharkController";
import { SoundController } from "./controllers/SoundController";
import { KNXController } from "./controllers/KNXController";
import { PlaywrightController } from "./controllers/PlaywrightController";
import { SlackController, markRestart, consumeRestartFlag } from "./controllers/SlackController";
import { WebsitePublisher } from "./controllers/WebsitePublisher";
import { GamePublisher } from "./controllers/GamePublisher";
import {
	ScoliaThrowPayload,
	FullConfig,
	PlayerStats,
	ScoliaThrowPayload as ScoliaPayload,
} from "./types/index";

const RESTART_FLAG = path.join(process.cwd(), "data", ".restart-flag");

export class Application {
	private logger: Logger;
	private config: FullConfig;
	private gameState: GameState;
	private lightsharkController: LightSharkController;
	private soundController: SoundController;
	private knxController: KNXController;
	private playwrightController: PlaywrightController;
	private eventOrchestrator: EventOrchestrator;
	private ws: WebSocket.WebSocket | null = null;
	private reconnectTimeout: NodeJS.Timeout | null = null;
	private idleTimer: NodeJS.Timeout | null = null;
	private scoreboardServer: ScoreboardServer | null = null;
	private gameLog: GameLog | null = null;
	private historyStore: HistoryStore | null = null;
	private slackController: SlackController;
	private websitePublisher: WebsitePublisher;
	private gamePublisher: GamePublisher;
	private scoreboardShowing = false;
	private running = false;

	constructor(private configPath?: string) {
		// Initialize config
		const configManager = new ConfigManager(configPath);
		this.config = configManager.load();

		// Initialize logger
		const loggerConfig: LoggerConfig = this.config.logging;
		this.logger = new Logger(loggerConfig);

		// Slack controller — disabled/unconfigured becomes a no-op
		this.slackController = new SlackController(
			this.config.notifications ?? { enabled: false },
			this.logger,
			async () => {
				this.logger.warn("♻️  Restart requested via Slack — exiting (pm2 will restart)");
				markRestart(RESTART_FLAG);
				process.exit(0);
			},
		);

		// Website publisher — disabled/unconfigured becomes a no-op
		this.websitePublisher = new WebsitePublisher(this.config.scoreboard?.website, this.logger);

		// Game push — queues every finished game with full dart data for the stats receiver
		this.gamePublisher = new GamePublisher(this.config.gamePush, this.logger);

		// Initialize game state with persistence
		this.gameState = new GameState();

		// Initialize controllers
		this.lightsharkController = new LightSharkController(
			this.config.lightshark,
			this.logger,
		);
		this.soundController = new SoundController(this.config, this.logger);
		this.knxController = new KNXController(this.config.knx, this.logger);
		this.playwrightController = new PlaywrightController(
			this.config.playwright,
			this.logger,
		);

		// Initialize orchestrator (central handler)
		this.eventOrchestrator = new EventOrchestrator(
			this.gameState,
			this.config,
			this.logger,
			this.lightsharkController,
			this.soundController,
			this.knxController,
			this.playwrightController,
		);

		// GameLog — persistent local stats tracker for games played while app is running
		this.gameLog = new GameLog(this.logger);
		// HistoryStore — one-time Scolia history export (data/scolia-history.json)
		this.historyStore = new HistoryStore(this.logger);

		// Attach Playwright event listeners for bust/leg-won/set-won
		this.playwrightController.on("bust", () => {
			const player = this.gameState.getCurrentPlayer();
			if (player) this.gameLog?.recordBust(player);
			this.handleBustDetected();
		});

		this.playwrightController.on("leg-won", (winner?: string) => {
			if (winner) {
				this.gameState.setCurrentPlayer(winner);
				this.soundController.setCurrentPlayer(winner);
			}
			this.handleLegWon();
		});

		this.playwrightController.on("set-won", (winner?: string) => {
			if (winner) {
				this.gameState.setCurrentPlayer(winner);
				this.soundController.setCurrentPlayer(winner);
			}
			this.handleSetWon();
		});

		this.playwrightController.on("eliminated", (name?: string, score?: number | null) => {
			// Pass name directly — do NOT setCurrentPlayer to the eliminated player.
			// If elimination and win happen on the same turn, currentPlayer must stay
			// as the active thrower so the subsequent set-won event fires for the right person.
			this.handlePlayerEliminated(name, score ?? undefined);
		});

		// Update active player when Playwright detects a new thrower
		this.playwrightController.on("player-change", (name: string) => {
			this.gameState.setCurrentPlayer(name);
			this.soundController.setCurrentPlayer(name);
			this.logger.info(`🎯 Active player: ${name}`);
		});

		this.playwrightController.on("game-ended-stats", (payload: any) => {
			const record = this.gameLog?.recordGame(payload);
			if (record) this.gamePublisher.enqueue(record, payload);
			if (this.config.scoreboard?.enabled) {
				this.pushStatsToScoreboard();
			}
		});

		this.playwrightController.on("game-mode", (mode: string) => {
			this.gameState.setGameMode(mode);
			// Bull-throw phase started — cancel scoreboard timer and return to game view
			if (this.config.scoreboard?.enabled) {
				this.cancelIdleTimer();
				if (this.scoreboardShowing) {
					this.scoreboardShowing = false;
					this.playwrightController.showGame().catch(() => {});
				}
			}
		});

		// Route Scolia messages intercepted from the web app's WebSocket
		this.playwrightController.on("scoliamessage", (data: string) => {
			this.handleScoliaMessage(data);
		});

		// Play a sound when a game starts based on player count
		this.playwrightController.on("game-started", (names: string[]) => {
			this.logger.info(`🎮 Game started with ${names.length} players`);
			this.cancelIdleTimer();
			if (this.config.scoreboard?.enabled) {
				this.scoreboardShowing = false;
				this.playwrightController.showGame().catch(() => {});
			}
			this.gameLog?.startGame();
			if (names.length >= 4) {
				this.soundController.playSound("important_round");
			}
		});

		// Mute Scolia's browser audio while the app plays its own sounds.
		// Set playwright.muteDuringOurSounds: false in config to let both play simultaneously.
		if (this.config.playwright.muteDuringOurSounds !== false) {
			this.soundController.on("playing", () => {
				this.playwrightController.muteAudio().catch(() => {});
			});
			this.soundController.on("stopped", () => {
				this.playwrightController.unmuteAudio().catch(() => {});
			});
		}
	}

	async start(): Promise<void> {
		try {
			this.logger.info("========================================");
			this.logger.info("Scolia Light Controller - Starting");
			this.logger.info("========================================");

			this.running = true;
			this.gamePublisher.start();

			// 1. Connect to LightShark
			if (this.config.lightshark.enabled) {
				const connected = await this.lightsharkController.testConnection();
				if (connected) {
					this.logger.success("✓ LightShark connected");
				} else {
					this.logger.warn("⚠ LightShark connection failed");
				}
			}

			// 2. Connect to KNX
			if (this.config.knx.enabled) {
				const connected = await this.knxController.connect();
				if (connected) {
					this.logger.success("✓ KNX connected");
				}
			}

			// 3. Launch Playwright
			if (this.config.playwright.enabled) {
				await this.playwrightController.launch();

				// Start scoreboard server and open the scoreboard page in a background tab
				const sb = this.config.scoreboard;
				if (sb?.enabled) {
					const port = sb.port ?? 3456;

					this.scoreboardServer = new ScoreboardServer(this.logger);
					this.scoreboardServer.start(port, sb.host);
					// Push initial stats from GameLog immediately (instant, no network)
					this.pushStatsToScoreboard();

					await this.playwrightController.openScoreboardPage(`http://127.0.0.1:${port}`);
					// Opening a new tab steals browser focus — return focus to Scolia immediately.
					await this.playwrightController.showGame();

					const startupDelay = sb.startupDelayMs ?? 5000;
					this.startIdleTimer(startupDelay);
				}
			}

			// 4. Connect to Scolia WebSocket (direct API)
			// Skip when proxyWebSocket:true — throws come from the Playwright browser proxy instead.
			// Running both simultaneously causes every throw to fire twice.
			if (!this.config.scolia.simulationMode && !this.config.playwright.proxyWebSocket) {
				this.connectScolia();
			} else if (this.config.playwright.proxyWebSocket) {
				this.logger.info("proxyWebSocket enabled — throw events via Playwright browser proxy");
			} else {
				this.logger.info("Simulation mode enabled - no Scolia connection");
			}

			// 5. Setup graceful shutdown
			process.on("SIGINT", () => this.shutdown());
			process.on("SIGTERM", () => this.shutdown());

			// Start Slack listener (no-op if unconfigured)
			await this.slackController.start();

			// If this startup was triggered by a Slack !restart, confirm it
			if (consumeRestartFlag(RESTART_FLAG)) {
				await this.slackController.send("✅ Back online after restart");
			}

			this.logger.success("Application started");
		} catch (err) {
			this.logger.error("Failed to start application:", err);
			await this.shutdown();
			process.exit(1);
		}
	}

	private connectScolia(): void {
		try {
			const { serverUrl, serialNumber, accessToken } = this.config.scolia;
			const wsUrl = `${serverUrl}?serialNumber=${serialNumber}&accessToken=${accessToken}`;
			this.logger.info(`Connecting to Scolia: ${serverUrl}`);

			this.ws = new WebSocket.WebSocket(wsUrl);

			this.ws.on("open", () => {
				this.logger.success("✓ Scolia WebSocket connected");
				this.reconnectTimeout = null;
			});

			this.ws.on("message", (data: WebSocket.RawData) => {
				this.handleScoliaMessage(data.toString());
			});

			this.ws.on("close", () => {
				this.logger.warn("Scolia WebSocket closed");
				this.gameState.reset();
				if (this.running) {
					this.scheduleReconnect();
				}
			});

			this.ws.on("error", (err: Error) => {
				this.logger.error("Scolia WebSocket error:", err.message);
			});
		} catch (err) {
			this.logger.error("Failed to connect to Scolia:", err);
			if (this.running) {
				this.scheduleReconnect();
			}
		}
	}

	private scheduleReconnect(): void {
		if (this.reconnectTimeout) return;

		const delay = this.config.scolia.reconnectDelay;
		const jitter = Math.random() * 2000;
		const totalDelay = delay + jitter;

		this.logger.info(
			`Reconnecting to Scolia in ${Math.round(totalDelay)}ms...`,
		);
		this.reconnectTimeout = setTimeout(() => {
			this.reconnectTimeout = null;
			this.connectScolia();
		}, totalDelay);
	}

	private handleScoliaMessage(data: string): void {
		try {
			const msg = JSON.parse(data);

			switch (msg.type) {
				case "HELLO_CLIENT":
					this.logger.success("Scolia welcomed us");
					this.ws?.send(JSON.stringify({ type: "GET_SBC_STATUS" }));
					break;

				case "THROW_DETECTED": {
					// Any throw means game activity is happening — cancel scoreboard idle timer
					if (this.config.scoreboard?.enabled) {
						this.cancelIdleTimer();
						if (this.scoreboardShowing) {
							this.scoreboardShowing = false;
							this.playwrightController.showGame().catch(() => {});
						}
					}
					// Social API wraps data in payload; browser WS (proxyWebSocket:true) sends it flat
					const throwPayload = msg.payload ?? { sector: msg.sector, coordinates: msg.coordinates, bounceout: msg.bounceout };
					this.eventOrchestrator.handleThrowDetected(throwPayload);
					break;
				}

				case "TAKEOUT_STARTED":
					this.eventOrchestrator.handleTakeoutStarted();
					break;

				case "TAKEOUT_FINISHED":
					this.eventOrchestrator.handleTakeoutFinished();
					break;

				case "SBC_STATUS":
				case "SBC_STATUS_CHANGED":
					this.logger.debug(`SBC Status: ${msg.status}`);
					break;

				case "ACKNOWLEDGED":
					this.logger.debug("Message acknowledged");
					break;

				case "REFUSED":
					this.logger.warn(`Message refused: ${msg.reason}`);
					break;

				default:
					// Log at info so we can identify elimination/game-state WS messages in production logs
					this.logger.info(`WS: ${msg.type} ${JSON.stringify(msg).slice(0, 200)}`);
			}
		} catch (err) {
			this.logger.error("Failed to parse Scolia message:", err);
		}
	}

	private async handleBustDetected(): Promise<void> {
		await this.eventOrchestrator.handleBustDetected();
	}

	private async handleLegWon(): Promise<void> {
		await this.eventOrchestrator.handleLegWon();
	}

	private async handleSetWon(): Promise<void> {
		await this.eventOrchestrator.handleSetWon();
		if (this.config.scoreboard?.enabled) {
			// Push current stats (GameLog records the game when GAME_ENDED_STATISTICS arrives) then show scoreboard
			this.pushStatsToScoreboard();
			const delay = this.config.scoreboard.idleDelayMs ?? 30000;
			this.startIdleTimer(delay);
		}
	}

	private startIdleTimer(delayMs: number): void {
		this.cancelIdleTimer();
		this.idleTimer = setTimeout(async () => {
			this.idleTimer = null;
			this.scoreboardShowing = true;
			await this.playwrightController.showScoreboard();
		}, delayMs);
	}

	private cancelIdleTimer(): void {
		if (this.idleTimer) {
			clearTimeout(this.idleTimer);
			this.idleTimer = null;
		}
	}

	private pushStatsToScoreboard(): void {
		if (!this.scoreboardServer || !this.gameLog) return;
		const sb = this.config.scoreboard;
		const players = sb?.players ?? Object.keys(this.config.players ?? {});
		const vipMin = sb?.vipMinPlayers ?? 3;

		// Every configured season, including one that hasn't started yet — the server
		// picks the current one per request, so the switch happens at midnight on its own.
		const seasons: SeasonStats[] = resolveSeasons(sb).map((season) => ({
			season,
			stats: this.seasonStats(season, players, vipMin),
			recentGames: this.gameLog!.getRecentGames(players, vipMin, 10, season.startMs, season.endMs),
		}));
		this.scoreboardServer.updateSeasons(seasons);

		// "Today" starts at 05:00 — sessions can run past midnight
		const now = new Date();
		const cutoff = new Date(now);
		cutoff.setHours(5, 0, 0, 0);
		if (now < cutoff) cutoff.setDate(cutoff.getDate() - 1); // before 05:00 → yesterday's 05:00
		const todayStats = this.gameLog.getPlayerStats(players, vipMin, cutoff.getTime());
		this.scoreboardServer.updateTodayStats(todayStats);
		const current = currentSeason(resolveSeasons(sb));
		const stats = seasons.find((s) => s.season === current)?.stats ?? [];
		this.websitePublisher.publish(stats, todayStats);
	}

	// One season's table: exported games (before the export date) + GameLog games
	// after it, both limited to the season's dates.
	private seasonStats(season: Season, players: string[], vipMin: number): PlayerStats[] {
		const gameLog = this.gameLog!;
		if (!this.historyStore?.available) return gameLog.getPlayerStats(players, vipMin, season.startMs, season.endMs);

		const historical = this.historyStore.getPlayerStats(players, vipMin, season.startMs, season.endMs);
		// GameLog only after the export, so games in both sources aren't counted twice
		const liveFrom = Math.max(season.startMs, this.historyStore.fetchedAtMs + 1);
		const live = gameLog.getPlayerStats(players, vipMin, liveFrom, season.endMs);
		return players.map((nick) => {
			const h = historical.find((s) => s.nickname === nick)!;
			const l = live.find((s) => s.nickname === nick)!;
			const gamesPlayed = h.gamesPlayed + l.gamesPlayed;
			const wins = h.wins + l.wins;
			return {
				nickname: nick,
				gamesPlayed,
				wins,
				winPct: gamesPlayed > 0 ? Math.round((wins / gamesPlayed) * 100) : 0,
				eliminations: h.eliminations + l.eliminations,
				eliminated: h.eliminated + l.eliminated,
				oneEighties: h.oneEighties + l.oneEighties,
				hundredPlus: h.hundredPlus + l.hundredPlus,
				highestRound: Math.max(h.highestRound, l.highestRound),
				busts: l.busts,
				highestCheckout: Math.max(h.highestCheckout, l.highestCheckout),
			};
		});
	}

	private async handlePlayerEliminated(playerName?: string, score?: number): Promise<void> {
		await this.eventOrchestrator.handlePlayerEliminated(playerName, score);
	}

	async shutdown(): Promise<void> {
		this.logger.info("Shutting down...");
		this.running = false;

		this.cancelIdleTimer();

		if (this.reconnectTimeout) {
			clearTimeout(this.reconnectTimeout);
		}

		if (this.ws) {
			this.ws.close();
			this.ws = null;
		}

		if (this.config.knx.enabled) {
			this.knxController.disconnect();
		}

		if (this.config.playwright.enabled) {
			await this.playwrightController.stop();
		}

		await this.slackController.stop();
		this.scoreboardServer?.stop();
		this.websitePublisher.stop();
		this.gamePublisher.stop();
		this.lightsharkController.close();
		this.soundController.close();
		this.logger.info("Shutdown complete");
		this.logger.close();
	}
}
