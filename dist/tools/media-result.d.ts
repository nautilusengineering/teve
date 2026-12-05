import type { ToolDefinition } from "../define.js";
import { type ToolArtifactStore } from "../tool-artifacts.js";
import { type ToolArtifact } from "../tool-media-ref.js";
import type { ToolResultViews } from "../types.js";
import { type ToolModelOutputContext } from "../vendor/eve/tools/model-output.js";
export interface ArtifactTarget {
    store: ToolArtifactStore;
    scope: string;
    expiresAt: number;
}
export declare function archiveToolClientResult(output: unknown, target: ArtifactTarget): Promise<ToolArtifact | undefined>;
export declare function projectStoredToolResult(definition: Pick<ToolDefinition, "toModelOutput">, output: unknown, context: Omit<ToolModelOutputContext, "defaultModelOutput">, options: {
    target?: ArtifactTarget;
    claude: boolean;
    signal: AbortSignal;
    allowProjection?: (value: unknown) => boolean;
}): Promise<ToolResultViews>;
