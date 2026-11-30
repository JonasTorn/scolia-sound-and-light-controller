import { SpecialEventDetector } from "../../src/core/SpecialEventDetector";
import { GameThrow, SpecialEventDefinition } from "../../src/types/index";

const testEventDefs: SpecialEventDefinition[] = [
	{
		name: "180",
		enabled: true,
		priority: 3,
		detector: "sumLastN",
		params: { n: 3, targetSum: 180 },
		lights: [
			{ executor: { page: 1, column: 6, row: 2 }, mode: "additive" },
			{ executor: { page: 1, column: 7, row: 2 }, mode: "additive" },
		],
	},
	{
		name: "120",
		enabled: true,
		priority: 3,
		detector: "consecutivePattern",
		params: { pattern: [60, 60] },
		sound: { files: ["core/one_twenty.wav"] },
	},
	{
		name: "123",
		enabled: true,
		priority: 2,
		detector: "sequentialSegments",
		params: { throws: ["s1", "s2", "s3"] },
		sound: { files: ["core/one_two_three.wav"] },
	},
	{
		name: "111",
		enabled: true,
		priority: 1,
		detector: "sequentialSegments",
		params: { throws: ["s1", "s1", "s1"] },
		sound: { files: ["core/three_ones.wav"] },
	},
	{
		name: "007",
		enabled: true,
		priority: 2,
		detector: "sequentialSegments",
		params: { throws: ["None", "None", "s7"] },
		sound: { files: ["core/double_oh_seven.wav"] },
	},
	{
		name: "1337",
		enabled: true,
		priority: 2,
		detector: "concatenatesTo",
		params: { number: 1337 },
		sound: { files: ["core/1337.wav"] },
	},
	{
		name: "1904",
		enabled: true,
		priority: 2,
		detector: "concatenatesTo",
		params: { number: 1904 },
		sound: { files: ["core/nineteen_oh_four.wav"] },
	},
	{
		name: "404",
		enabled: true,
		priority: 2,
		detector: "concatenatesTo",
		params: { number: 404 },
		sound: { files: ["core/four_oh_four.wav"] },
	},
	{
		name: "three_misses",
		enabled: true,
		priority: 2,
		detector: "consecutiveMisses",
		params: { count: 3 },
		sound: { files: ["core/three_misses.wav"] },
	},
];

describe("SpecialEventDetector", () => {
	let detector: SpecialEventDetector;

	beforeEach(() => {
		detector = new SpecialEventDetector(testEventDefs);
	});

	const createThrow = (
		points: number,
		segment: number,
		multiplier: number,
	): GameThrow => ({
		points,
		segment,
		multiplier,
		timestamp: Date.now(),
		playedEvents: {},
	});

	describe("180 Detection", () => {
		it("should detect 180 (sum of last 3 throws)", () => {
			const history: GameThrow[] = [
				createThrow(60, 20, 3), // T20 = 60
				createThrow(60, 20, 3), // T20 = 60
			];
			const current = createThrow(60, 20, 3); // T20 = 60

			const result = detector.detect(history, current);

			expect(result).not.toBeNull();
			expect(result?.name).toBe("180");
		});

		it("should not detect 180 with different sum", () => {
			const history: GameThrow[] = [
				createThrow(60, 20, 3),
				createThrow(50, 25, 1),
			];
			const current = createThrow(60, 20, 3);

			const result = detector.detect(history, current);

			// Should not be 180
			expect(result?.name).not.toBe("180");
		});

		it("should not detect 180 with insufficient throws", () => {
			const history: GameThrow[] = [createThrow(60, 20, 3)];
			const current = createThrow(120, 0, 0);

			const result = detector.detect(history, current);

			// Not enough history
			expect(result?.name).not.toBe("180");
		});
	});

	describe("120 Detection", () => {
		it("should detect 120 (two consecutive T20s)", () => {
			const history: GameThrow[] = [createThrow(60, 20, 3)]; // T20 = 60
			const current = createThrow(60, 20, 3); // T20 = 60

			const result = detector.detect(history, current);

			expect(result?.name).toBe("120");
		});

		it("should not detect 120 with only one T20", () => {
			const history: GameThrow[] = [createThrow(20, 20, 1)]; // S20 = 20
			const current = createThrow(60, 20, 3); // T20 = 60

			const result = detector.detect(history, current);

			expect(result?.name).not.toBe("120");
		});
	});

	describe("1-2-3 Detection", () => {
		it("should detect 1-2-3 sequence", () => {
			const history: GameThrow[] = [
				createThrow(1, 1, 1), // S1
				createThrow(2, 2, 1), // S2
			];
			const current = createThrow(3, 3, 1); // S3

			const result = detector.detect(history, current);

			expect(result?.name).toBe("123");
		});

		it("should not detect 1-2-3 with doubles", () => {
			const history: GameThrow[] = [
				createThrow(2, 1, 2), // D1
				createThrow(4, 2, 2), // D2
			];
			const current = createThrow(6, 3, 2); // D3

			const result = detector.detect(history, current);

			expect(result?.name).not.toBe("123");
		});
	});

	describe("Three Ones Detection", () => {
		it("should detect three consecutive single 1s", () => {
			const history: GameThrow[] = [createThrow(1, 1, 1), createThrow(1, 1, 1)];
			const current = createThrow(1, 1, 1);

			const result = detector.detect(history, current);

			expect(result?.name).toBe("111");
		});
	});

	describe("007 Detection", () => {
		it("should detect 007 (miss, miss, single 7)", () => {
			const history: GameThrow[] = [
				createThrow(0, 0, 1), // Miss
				createThrow(0, 0, 1), // Miss
			];
			const current = createThrow(7, 7, 1); // S7

			const result = detector.detect(history, current);

			expect(result?.name).toBe("007");
		});

		it("should not detect 007 with different segment", () => {
			const history: GameThrow[] = [createThrow(0, 0, 1), createThrow(0, 0, 1)];
			const current = createThrow(3, 3, 1); // S3, not S7

			const result = detector.detect(history, current);

			expect(result?.name).not.toBe("007");
		});
	});

	describe("1337 Detection (concatenatesTo)", () => {
		it("should detect 1337 with s13, s3, s7", () => {
			const history: GameThrow[] = [
				createThrow(13, 13, 1), // S13
				createThrow(3, 3, 1),  // S3
			];
			const current = createThrow(7, 7, 1); // S7

			const result = detector.detect(history, current);

			expect(result?.name).toBe("1337");
		});

		it("should detect 1337 with s1, T11 (33p), s7", () => {
			const history: GameThrow[] = [
				createThrow(1, 1, 1),   // S1
				createThrow(33, 11, 3), // T11 = 33p
			];
			const current = createThrow(7, 7, 1); // S7

			const result = detector.detect(history, current);

			expect(result?.name).toBe("1337");
		});
	});

	describe("19-04 Detection (concatenatesTo)", () => {
		it("should detect 1904 (19p, miss, 4p)", () => {
			const history: GameThrow[] = [
				createThrow(19, 19, 1), // S19
				createThrow(0, 0, 1),  // Miss
			];
			const current = createThrow(4, 4, 1); // S4

			const result = detector.detect(history, current);

			expect(result?.name).toBe("1904");
		});

		it("should detect 1904 with d2 as the final 4p throw", () => {
			const history: GameThrow[] = [
				createThrow(19, 19, 1), // S19
				createThrow(0, 0, 1),  // Miss
			];
			const current = createThrow(4, 2, 2); // D2 = 4p

			const result = detector.detect(history, current);

			expect(result?.name).toBe("1904");
		});
	});

	describe("404 Detection (concatenatesTo)", () => {
		it("should detect 404 (4p, miss, 4p)", () => {
			const history: GameThrow[] = [
				createThrow(4, 4, 1), // S4
				createThrow(0, 0, 1), // Miss
			];
			const current = createThrow(4, 4, 1); // S4

			const result = detector.detect(history, current);

			expect(result?.name).toBe("404");
		});

		it("should detect 404 with d2 (also 4p)", () => {
			const history: GameThrow[] = [
				createThrow(4, 2, 2), // D2 = 4p
				createThrow(0, 0, 1), // Miss
			];
			const current = createThrow(4, 4, 1); // S4

			const result = detector.detect(history, current);

			expect(result?.name).toBe("404");
		});
	});

	describe("Three Misses Detection", () => {
		it("should detect three consecutive misses", () => {
			const history: GameThrow[] = [createThrow(0, 0, 1), createThrow(0, 0, 1)];
			const current = createThrow(0, 0, 1);

			const result = detector.detect(history, current);

			expect(result?.name).toBe("three_misses");
		});
	});

	describe("Pattern Priority", () => {
		it("should return first matching pattern", () => {
			// This is 1-2-3 which should match before other patterns
			const history: GameThrow[] = [createThrow(1, 1, 1), createThrow(2, 2, 1)];
			const current = createThrow(3, 3, 1);

			const result = detector.detect(history, current);

			expect(result?.name).toBe("123");
		});
	});

	describe("No Match", () => {
		it("should return null for non-matching patterns", () => {
			const history: GameThrow[] = [
				createThrow(20, 20, 1), // S20
				createThrow(30, 15, 2), // D15
			];
			const current = createThrow(25, 25, 1); // S25 (invalid segment, but for testing)

			const result = detector.detect(history, current);

			expect(result).toBeNull();
		});

		it("should handle empty history", () => {
			const current = createThrow(60, 20, 3);

			const result = detector.detect([], current);

			expect(result).toBeNull();
		});
	});

	describe("Special Events Config", () => {
		it("should have 180 enabled with light effects and no sound files configured", () => {
			const history: GameThrow[] = [
				createThrow(60, 20, 3),
				createThrow(60, 20, 3),
			];
			const current = createThrow(60, 20, 3);

			const result = detector.detect(history, current);

			expect(result?.name).toBe("180");
			expect(result?.effects.some((e) => e.type === "light")).toBe(true);
			// Sound effect object is always emitted; 180 has no files so files is undefined
			const soundEffect = result?.effects.find((e) => e.type === "sound") as any;
			expect(soundEffect?.files).toBeUndefined();
		});

		it("should have sound effect configured for special events", () => {
			const history: GameThrow[] = [createThrow(1, 1, 1), createThrow(2, 2, 1)];
			const current = createThrow(3, 3, 1);

			const result = detector.detect(history, current);

			const soundEffect = result?.effects.find((e) => e.type === "sound") as any;
			expect(soundEffect?.event).toBe("123");
		});
	});
});

describe("SpecialEventDetector — total / remaining score", () => {
	const defs: SpecialEventDefinition[] = [
		{
			name: "total=69",
			enabled: true,
			detector: "playerScoreIs",
			params: { score: 69 },
			gameModes: ["Elimination"],
		},
		{
			name: "remaining=69",
			enabled: true,
			detector: "remainingScoreIs",
			params: { score: 69 },
			roundConstraint: { throwNumber: 3 },
			gameModes: ["X01"],
		},
	];
	const detector = new SpecialEventDetector(defs);

	const dart = (points: number, extra: Partial<GameThrow> = {}): GameThrow => ({
		points,
		segment: points === 0 ? 0 : 1,
		multiplier: 1,
		timestamp: Date.now(),
		playedEvents: {},
		...extra,
	});

	// Turn starting at 100 left: 20 → 80, 1 → 79, 10 → 69
	const x01Turn = () => ({
		history: [dart(20, { remainingScore: 80 }), dart(1, { remainingScore: 79 })],
		current: dart(10, { remainingScore: 69 }),
	});

	it("fires total=69 in Elimination when the turn ends on 69", () => {
		const current = dart(5, { playerScore: 69 });
		expect(detector.detect([dart(1), dart(1)], current, null, "Elimination")?.name).toBe("total=69");
	});

	it("does not fire total=69 in X01", () => {
		const current = dart(5, { playerScore: 69 });
		expect(detector.detect([dart(1), dart(1)], current, null, "X01")).toBeNull();
	});

	it("fires remaining=69 on the 3rd dart in X01", () => {
		const { history, current } = x01Turn();
		expect(detector.detect(history, current, null, "X01")?.name).toBe("remaining=69");
	});

	it("does not fire remaining=69 before the 3rd dart", () => {
		const current = dart(31, { remainingScore: 69 });
		expect(detector.detect([], current, null, "X01")).toBeNull();
		expect(detector.detect([dart(20, { remainingScore: 80 })], dart(11, { remainingScore: 69 }), null, "X01")).toBeNull();
	});

	it("does not fire remaining=69 in Elimination", () => {
		const { history, current } = x01Turn();
		expect(detector.detect(history, current, null, "Elimination")).toBeNull();
	});

	it("does not fire remaining=69 after three misses on 69", () => {
		const history = [dart(0, { remainingScore: 69 }), dart(0, { remainingScore: 69 })];
		expect(detector.detect(history, dart(0, { remainingScore: 69 }), null, "X01")).toBeNull();
	});

	it("does not fire remaining=69 when the turn busts back to 69", () => {
		// 69 left: 20 → 49, 20 → 29, 40 → bust (score reverts to 69)
		const history = [dart(20, { remainingScore: 49 }), dart(20, { remainingScore: 29 })];
		expect(detector.detect(history, dart(40, { remainingScore: 69 }), null, "X01")).toBeNull();
	});
});

// Runs against the real events.config.ts: the exact-number events must win over the generic
// over_100 / under_10 events that match the same turn.
describe("SpecialEventDetector — exact numbers in the live config", () => {
	// eslint-disable-next-line @typescript-eslint/no-var-requires
	const detector = new SpecialEventDetector(undefined, require("../../config.json").executors);

	const dart = (segment: number, multiplier: number, extra: Partial<GameThrow> = {}): GameThrow => ({
		points: segment * multiplier,
		segment,
		multiplier,
		timestamp: Date.now(),
		playedEvents: {},
		...extra,
	});
	const miss = (extra: Partial<GameThrow> = {}) => dart(0, 1, extra);

	it.each([
		["sum=111", [dart(20, 3), dart(17, 3)], miss()],
		["sum=112", [dart(20, 3), dart(12, 3)], dart(16, 1)],
		["sum=123", [dart(20, 3), dart(20, 3)], dart(3, 1)],
	])("fires %s instead of over_100", (name, history, current) => {
		expect(detector.detect(history, current)?.name).toBe(name);
	});

	it("still fires over_100 for other sums over 100", () => {
		expect(detector.detect([dart(20, 3), dart(12, 3)], dart(17, 1))?.name).toBe("over_100");
	});

	it.each([111, 112, 123])("fires total=%i in Elimination only", (total) => {
		const history = [dart(20, 1), dart(20, 1)];
		const current = dart(12, 1, { playerScore: total });
		expect(detector.detect(history, current, null, "Elimination")?.name).toBe(`total=${total}`);
		expect(detector.detect(history, current, null, "X01")).toBeNull();
	});

	it.each([111, 112, 123, 300, 321, 404, 420])("fires remaining=%i instead of over_100", (left) => {
		// 60 + 20 + 20 = 100 scored this turn
		const history = [dart(20, 3, { remainingScore: left + 40 }), dart(20, 1, { remainingScore: left + 20 })];
		const current = dart(20, 1, { remainingScore: left });
		expect(detector.detect(history, current, null, "X01")?.name).toBe(`remaining=${left}`);
		expect(detector.detect(history, current, null, "Elimination")?.name).toBe("over_100");
	});

	it.each([
		[500, 501],
		[300, 301],
	])("fires remaining=%i instead of under_10 after a single 1 from %i", (left) => {
		const history = [dart(1, 1, { remainingScore: left }), miss({ remainingScore: left })];
		expect(detector.detect(history, miss({ remainingScore: left }), null, "X01")?.name).toBe(`remaining=${left}`);
	});

	it("lets 180 win over remaining=321", () => {
		const history = [dart(20, 3, { remainingScore: 441 }), dart(20, 3, { remainingScore: 381 })];
		expect(detector.detect(history, dart(20, 3, { remainingScore: 321 }), null, "X01")?.name).toBe("180");
	});

	it("carries the overlay over to remaining=420 and remaining=300", () => {
		const overlayOf = (left: number) => {
			const history = [dart(20, 3, { remainingScore: left + 40 }), dart(20, 1, { remainingScore: left + 20 })];
			const event = detector.detect(history, dart(20, 1, { remainingScore: left }), null, "X01");
			return (event?.effects.find((e) => e.type === "overlay") as any)?.file;
		};
		expect(overlayOf(420)).toBe("overlays/420.gif");
		expect(overlayOf(300)).toBe("overlays/300_kick.gif");
	});
});
