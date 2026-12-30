import { delivery } from "../protocol/session-projection/public-view.js";
export function startsReplyTurn(event, view) {
    const { cause } = event.data;
    return "deliveryId" in cause && delivery(view, cause.deliveryId)?.reply === true;
}
