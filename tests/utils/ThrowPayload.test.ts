import { throwPayloadFromMessage } from "../../src/utils/ThrowPayload";
import { SpecialEventDetector } from "../../src/core/SpecialEventDetector";
import { SectorParser } from "../../src/utils/SectorParser";
import { GameThrow } from "../../src/types/index";

describe("throwPayloadFromMessage", () => {
	it("uses the wrapped payload from the Social API as is", () => {
		const payload = { sector: "t20", coordinates: [1, 2] as [number, number], bounceout: false };
		expect(throwPayloadFromMessage({ type: "THROW_DETECTED", payload })).toBe(payload);
	});

	it("keeps the Elimination total from a flat browser message", () => {
		const msg = { type: "THROW_DETECTED", sector: "s7", coordinates: [3, 4], bounceout: false, playerScore: 69 };
		expect(throwPayloadFromMessage(msg)).toEqual({ sector: "s7", coordinates: [3, 4], bounceout: false, playerScore: 69 });
	});

	it("keeps the X01 points left from a flat browser message, including 0", () => {
		const msg = { type: "THROW_DETECTED", sector: "d20", coordinates: [0, 0], bounceout: false, remainingScore: 0 };
		expect(throwPayloadFromMessage(msg).remainingScore).toBe(0);
	});

	it("leaves the scores out when the message has none", () => {
		const payload = throwPayloadFromMessage({ type: "THROW_DETECTED", sector: "s1", coordinates: [0, 0], bounceout: false });
		expect(payload).toEqual({ sector: "s1", coordinates: [0, 0], bounceout: false });
	});

	// The round from 2026-12-04 where nothing played: 20 + 5 + 7, total 69 in Elimination.
	it("lets total=69 fire for the third dart of an Elimination round", () => {
		const toThrow = (msg: any): GameThrow => {
			const payload = throwPayloadFromMessage(msg);
			return { ...SectorParser.parse(payload.sector), timestamp: 0, playedEvents: {}, playerScore: payload.playerScore };
		};
		const flat = (sector: string, extra = {}) => ({ type: "THROW_DETECTED", sector, coordinates: [0, 0], bounceout: false, ...extra });

		const history = [toThrow(flat("s20")), toThrow(flat("S5"))];
		const current = toThrow(flat("s7", { playerScore: 69 }));
		expect(new SpecialEventDetector().detect(history, current, "Laser", "Elimination")?.name).toBe("total=69");
	});
});
