import { buildBackfill } from "../../src/core/GameBackfill";

const history: any = {
	fetchedAt: "2026-08-28T07:06:00.587Z",
	boardId: "b",
	boardName: "Board",
	games: [
		{
			_id: "h2", type: "X01", startTime: "2026-08-20T10:00:00.000Z", players: ["Laser", "Sony"],
			perPlayer: {
				Laser: { won: false, oneEighties: 1, highestCheckout: 40, eliminations: 0, eliminated: 0, hundredPlus: 2, highestRound: 180 },
				Sony: { won: true, oneEighties: 0, highestCheckout: 32, eliminations: 0, eliminated: 0, hundredPlus: 0, highestRound: 60 },
			},
		},
		{
			_id: "h1", type: "Elimination", startTime: "2026-08-10T11:21:42.821Z", players: ["Groggen"],
			perPlayer: { Groggen: { won: false, oneEighties: 0, highestCheckout: 0, eliminations: 3, eliminated: 0, hundredPlus: 0, highestRound: 60 } },
		},
	],
};

const rec = (id: string, iso: string, scoliaId?: string): any => ({
	id, timestamp: Date.parse(iso), date: "", gameMode: "Elimination", players: ["Laser"], winner: "Laser", scoliaId,
	perPlayer: { Laser: { eliminations: 1, eliminated: 0, oneEighties: 0, hundredPlus: 0, highestRound: 60, busts: 2 } },
});

describe("buildBackfill", () => {
	it("takes every history game and the game-log games after the export, oldest first", () => {
		const records = [
			rec("before", "2026-08-27T10:52:24.022Z"), // inside the export window — scoreboard skips it too
			rec("mtl-old-id", "2026-09-05T12:00:00.000Z"),
			rec("x", "2026-10-22T12:57:24.425Z", "6ad9ec14"),
		];
		const games = buildBackfill(history, records, new Set());
		expect(games.map((g) => g.scoliaId)).toEqual(["h1", "h2", "mtl-old-id", "6ad9ec14"]);
		expect(games.map((g) => g.summary.source)).toEqual(["scolia-history", "scolia-history", "game-log", "game-log"]);
	});

	it("turns a history game into a summary with the winner and without busts", () => {
		const [, h2] = buildBackfill(history, [], new Set());
		expect(h2.summary).toEqual({
			startTime: "2026-08-20T10:00:00.000Z",
			gameMode: "X01",
			players: ["Laser", "Sony"],
			winner: "Sony",
			perPlayer: {
				Laser: { eliminations: 0, eliminated: 0, oneEighties: 1, hundredPlus: 2, highestRound: 180 },
				Sony: { eliminations: 0, eliminated: 0, oneEighties: 0, hundredPlus: 0, highestRound: 60 },
			},
			source: "scolia-history",
		});
		expect(buildBackfill(history, [], new Set())[0].summary.winner).toBeNull();
	});

	it("skips games already sent with darts", () => {
		const records = [rec("x", "2026-11-18T12:00:00.000Z", "sent1")];
		expect(buildBackfill(history, records, new Set(["sent1", "h1"])).map((g) => g.scoliaId)).toEqual(["h2"]);
	});

	it("takes the whole game log when there is no history export", () => {
		expect(buildBackfill(null, [rec("a", "2026-08-01T00:00:00.000Z")], new Set())).toHaveLength(1);
	});
});
