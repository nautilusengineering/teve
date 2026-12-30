import type { AgentDescription } from "../../../../channels/shims/channel.js";
import type { OAuthResourceOptions, UnauthorizedChallenge } from "../../channel/auth/definitions.js";
import type { JsonValue } from "../../shared/json.js";
/** An `AgentSkill`: what the card advertises, not an eve skill file. */
export interface A2aAgentSkill {
    readonly id: string;
    readonly name: string;
    readonly description: string;
    readonly tags: readonly string[];
    readonly examples?: readonly string[];
    readonly inputModes?: readonly string[];
    readonly outputModes?: readonly string[];
}
/** Agent Card fields an application can set or override. */
export interface A2aAgentCardOptions {
    readonly name?: string;
    readonly description?: string;
    /** Defaults to the agent's compiled skills, or one skill built from its description. */
    readonly skills?: readonly A2aAgentSkill[];
    readonly provider?: {
        readonly organization: string;
        readonly url: string;
    };
    /** The agent's version. Defaults to the installed eve version. */
    readonly version?: string;
    readonly documentationUrl?: string;
    readonly iconUrl?: string;
    /**
     * `securitySchemes` and `securityRequirements` as A2A JSON, replacing the ones read from `auth`:
     * an HTTP scheme per challenge its strategies declare (`Basic`, `Bearer`), or none when they
     * declare none, as `none()` does.
     */
    readonly securitySchemes?: Readonly<Record<string, JsonValue>>;
    readonly securityRequirements?: readonly JsonValue[];
}
export interface BuildAgentCardInput {
    readonly described: AgentDescription;
    readonly endpointUrl: string;
    readonly eveVersion: string;
    readonly fileInputModes: readonly string[];
    readonly security: CardSecurity;
    readonly options: A2aAgentCardOptions | undefined;
}
export interface CardSecurity {
    readonly challenges: readonly UnauthorizedChallenge[];
    readonly oauth: OAuthResourceOptions | undefined;
}
export declare function buildAgentCard(input: BuildAgentCardInput): Record<string, JsonValue>;
export declare function agentCardResponse(request: Request, card: unknown, headers: Readonly<Record<string, string>>): Promise<Response>;
