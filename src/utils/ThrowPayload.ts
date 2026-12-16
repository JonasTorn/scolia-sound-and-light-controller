import { ScoliaThrowPayload } from "../types/index";

// Builds the throw payload from a THROW_DETECTED message.
// The Social API wraps the throw in `payload`; the browser WS (PlaywrightController) sends it flat,
// with the scores the total= / remaining= events need.
export function throwPayloadFromMessage(msg: any): ScoliaThrowPayload {
	if (msg.payload) return msg.payload;
	return {
		sector: msg.sector,
		coordinates: msg.coordinates,
		bounceout: msg.bounceout,
		...(typeof msg.playerScore === "number" && { playerScore: msg.playerScore }),
		...(typeof msg.remainingScore === "number" && { remainingScore: msg.remainingScore }),
	};
}
