import { type SignInSurface } from "../../../channel/sign-in.js";
import type { ChatSdkChannelEvents } from "./chatSdkChannel.js";
type SignInChannel = Parameters<NonNullable<ChatSdkChannelEvents["interaction.opened"]>>[1]["channel"];
export declare function chatSdkSignIns(channel: SignInChannel): SignInSurface | undefined;
export {};
