import { type DeliverSubscriptionEventInput, type DeliverSubscriptionEventResult, type SubscriptionRouteInput } from "./types.js";
type DeliverActivity = (input: DeliverSubscriptionEventInput) => Promise<DeliverSubscriptionEventResult>;
export declare function createSubscriptionRouteWorkflow(deliverActivity: DeliverActivity): (input: SubscriptionRouteInput) => Promise<void>;
export {};
