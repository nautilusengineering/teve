import decide, { shouldStop } from "./decide.js";

export default { ...decide, deferred: true, retries: 0, endsTurn: shouldStop, toModelOutput: undefined };
