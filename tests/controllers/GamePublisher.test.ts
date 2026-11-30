import { GamePublisher, GAME_FORMAT } from "../../src/controllers/GamePublisher";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

const logger: any = { info: () => {}, warn: jest.fn(), debug: () => {}, error: () => {}, success: () => {} };

const record = (id: string, timestamp = 1759316420625): any => ({
	id, timestamp, date: "", gameMode: "X01", players: ["Laser", "Sony"], winner: "Laser", scoliaId: id,
	perPlayer: { Laser: { eliminations: 0, eliminated: 0, oneEighties: 1, hundredPlus: 2, highestRound: 180, busts: 0 } },
});

const payload = (id: string): any => ({ game: { _id: id, history: { sets: [{ legs: [] }] } } });

const config = { enabled: true, url: "https://app.example.test/api/dart/games", token: "secret" };

describe("GamePublisher", () => {
	let dir: string;
	let archive: string;
	let fetchMock: jest.Mock;
	const queued = () => fs.readdirSync(dir).filter((f) => f.endsWith(".json"));

	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "game-outbox-"));
		archive = fs.mkdtempSync(path.join(os.tmpdir(), "game-archive-"));
		fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 201 });
		(global as any).fetch = fetchMock;
		logger.warn.mockClear();
	});

	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
		fs.rmSync(archive, { recursive: true, force: true });
	});

	it("does nothing when disabled", async () => {
		const pub = new GamePublisher({ enabled: false, url: "x", token: "y" }, logger, dir, archive);
		pub.enqueue(record("g1"), payload("g1"));
		expect(await pub.flush()).toBe(0);
		expect(queued()).toHaveLength(0);
		expect(fs.readdirSync(archive)).toHaveLength(0);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("queues without sending when url/token are missing", async () => {
		const pub = new GamePublisher({ enabled: true }, logger, dir, archive);
		pub.enqueue(record("g1"), payload("g1"));
		expect(await pub.flush()).toBe(0);
		expect(queued()).toHaveLength(1);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("posts the full payload plus summary with the token header, then dequeues", async () => {
		const pub = new GamePublisher(config, logger, dir, archive);
		pub.enqueue(record("g1"), payload("g1"));
		await pub.flush();

		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, init] = fetchMock.mock.calls[0];
		expect(url).toBe(config.url);
		expect(init.headers["X-Dart-Token"]).toBe("secret");
		const body = JSON.parse(init.body);
		expect(body.format).toBe(GAME_FORMAT);
		expect(body.scoliaId).toBe("g1");
		expect(body.summary).toMatchObject({ startTime: "2025-10-01T11:00:20.625Z", gameMode: "X01", winner: "Laser" });
		expect(body.summary.perPlayer.Laser.oneEighties).toBe(1);
		expect(body.payload).toEqual(payload("g1"));
		expect(queued()).toHaveLength(0);
		const kept = fs.readdirSync(archive);
		expect(kept).toHaveLength(1);
		expect(JSON.parse(fs.readFileSync(path.join(archive, kept[0]), "utf8"))).toEqual(body);
	});

	it("keeps games queued on network errors and retryable replies, sends them later in order", async () => {
		const pub = new GamePublisher(config, logger, dir, archive);
		fetchMock.mockRejectedValueOnce(new Error("ECONNREFUSED"));
		pub.enqueue(record("late", 2000), payload("late"));
		await pub.flush();
		fetchMock.mockResolvedValueOnce({ ok: false, status: 404 });
		pub.enqueue(record("early", 1000), payload("early"));
		await pub.flush();
		expect(queued()).toHaveLength(2);

		fetchMock.mockClear();
		expect(await pub.flush()).toBe(2);
		const ids = fetchMock.mock.calls.map((c) => JSON.parse(c[1].body).scoliaId);
		expect(ids).toEqual(["early", "late"]);
		expect(queued()).toHaveLength(0);
	});

	it("parks permanently rejected games without blocking the rest", async () => {
		const pub = new GamePublisher(config, logger, dir, archive);
		fetchMock.mockResolvedValueOnce({ ok: false, status: 422 }).mockResolvedValue({ ok: true, status: 201 });
		fs.writeFileSync(path.join(dir, "1000-bad.json"), "{}");
		fs.writeFileSync(path.join(dir, "2000-good.json"), "{}");

		expect(await pub.flush()).toBe(1);
		expect(queued()).toHaveLength(0);
		expect(fs.readdirSync(path.join(dir, "rejected"))).toEqual(["1000-bad.json"]);
	});

	it("overwrites a game reported twice instead of queueing a duplicate", () => {
		const pub = new GamePublisher({ enabled: true }, logger, dir, archive);
		pub.enqueue(record("g1"), payload("g1"));
		pub.enqueue(record("g1"), payload("g1"));
		expect(queued()).toHaveLength(1);
	});

	it("shares one run between concurrent flushes", async () => {
		const pub = new GamePublisher({ enabled: true }, logger, dir, archive);
		pub.enqueue(record("g1"), payload("g1"));
		const sender = new GamePublisher(config, logger, dir, archive);
		await Promise.all([sender.flush(), sender.flush()]);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});
	it("does not follow redirects and keeps the game queued when redirected", async () => {
		fetchMock.mockResolvedValueOnce({ ok: false, status: 301, headers: { get: () => "https://elsewhere.test/" } });
		const pub = new GamePublisher(config, logger, dir, archive);
		pub.enqueue(record("g1"), payload("g1"));
		expect(await pub.flush()).toBe(0);
		expect(fetchMock.mock.calls[0][1].redirect).toBe("manual");
		expect(queued()).toHaveLength(1);
		expect(fs.existsSync(path.join(dir, "rejected"))).toBe(false);
		expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("redirected (301"));
	});

	it("queues a game without darts: no payload, not archived, not sent until flushed", async () => {
		const pub = new GamePublisher(config, logger, dir, archive);
		const summary: any = { startTime: "2026-08-10T11:21:42.821Z", gameMode: "Elimination", players: ["Laser"], winner: "Laser", perPlayer: {}, source: "scolia-history" };
		expect(pub.queueWithoutDarts("old1", 1786360902821, summary)).toBe(true);
		expect(fetchMock).not.toHaveBeenCalled();
		expect(fs.readdirSync(archive)).toHaveLength(0);
		expect(queued()).toEqual(["1786360902821-old1.json"]);

		await pub.flush();
		const body = JSON.parse(fetchMock.mock.calls[0][1].body);
		expect(body).toMatchObject({ format: GAME_FORMAT, scoliaId: "old1", summary });
		expect(body).not.toHaveProperty("payload");
	});

	it("queues nothing without darts when disabled", () => {
		const pub = new GamePublisher({ enabled: false }, logger, dir, archive);
		expect(pub.queueWithoutDarts("old1", 1, {} as any)).toBe(false);
		expect(queued()).toHaveLength(0);
	});
});
