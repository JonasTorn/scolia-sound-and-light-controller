// One-time backfill: queues the older games (history export + game log, from
// before data/game-archive/ existed) in data/game-outbox/ without darts. The
// running app sends them on its next retry or restart; the receiver upserts on
// scoliaId, so running this twice is harmless.
//
//   npm run backfill-games -- --dry-run   # count only, writes nothing
//   npm run backfill-games
import * as fs from "fs";
import * as path from "path";
import { ConfigManager } from "./core/ConfigManager";
import { GamePublisher } from "./controllers/GamePublisher";
import { buildBackfill } from "./core/GameBackfill";
import { HistoryFile } from "./core/HistoryStore";
import { GameRecord } from "./core/GameLog";

const DATA_DIR = path.resolve(__dirname, "..", "data");
const dryRun = process.argv.includes("--dry-run");

function readJson<T>(file: string): T | null {
	const p = path.join(DATA_DIR, file);
	return fs.existsSync(p) ? (JSON.parse(fs.readFileSync(p, "utf8")) as T) : null;
}

const history = readJson<HistoryFile>("scolia-history.json");
const records = readJson<GameRecord[]>("game-log.json") ?? [];
let archived: string[] = [];
try {
	archived = fs.readdirSync(path.join(DATA_DIR, "game-archive")).filter((f) => f.endsWith(".json"));
} catch {
	// no archive yet
}
// Archive files are named <timestamp>-<scoliaId>.json
const archivedIds = new Set(archived.map((f) => f.slice(f.indexOf("-") + 1, -".json".length)));

const games = buildBackfill(history, records, archivedIds);
const fromHistory = games.filter((g) => g.summary.source === "scolia-history").length;
const range = games.length
	? `${games[0].summary.startTime.slice(0, 10)} – ${games[games.length - 1].summary.startTime.slice(0, 10)}`
	: "-";
console.log(
	`${games.length} older games to send (${fromHistory} from the history export, ${games.length - fromHistory} from the game log), ${range}. ` +
		`${archivedIds.size} games already in the archive are skipped.`,
);

if (dryRun) {
	console.log("Dry run — nothing queued.");
	process.exit(0);
}

const config = new ConfigManager().getConfig();
const logger: any = { info: console.log, warn: console.warn, error: console.error, debug: () => {}, success: console.log };
const publisher = new GamePublisher(config.gamePush, logger);
if (!config.gamePush?.enabled) {
	console.error("gamePush is not enabled in config.json — nothing queued.");
	process.exit(1);
}

let queued = 0;
for (const g of games) {
	if (publisher.queueWithoutDarts(g.scoliaId, g.timestamp, g.summary)) queued++;
}
console.log(`Queued ${queued} of ${games.length} in data/game-outbox/. Restart the app (pm2 restart scolia-new) to send them now.`);
