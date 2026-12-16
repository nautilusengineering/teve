import type { Interaction } from "../protocol/session-projection/ui-selectors.js";
import type { EveMessage } from "./message-types.js";
import type { ImportedMessage } from "../protocol/session-events/families/delivery.js";
import type { DeliveryRow, SessionPreviews, SessionView } from "../protocol/session-projection/tables.js";
export interface MessageSources {
    readonly view: SessionView;
    readonly previews: SessionPreviews;
    readonly interactions: Readonly<Record<string, Interaction>>;
}
export interface PlacedMessage {
    readonly at: number;
    readonly message: EveMessage;
}
export declare function assistantMessages(sources: MessageSources, turnIds?: ReadonlySet<string>): ReadonlyMap<string, readonly PlacedMessage[]>;
export declare function userMessage(row: DeliveryRow): EveMessage | undefined;
export declare function importedMessages(deliveryId: string, history: readonly ImportedMessage[]): readonly EveMessage[];
