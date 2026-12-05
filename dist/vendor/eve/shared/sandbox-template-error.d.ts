type SandboxTemplateNotProvisionedInput = 
/** The build recorded no prepared artifact for this agent node. */
{
    readonly nodeId: string;
    readonly providerName: string;
} | {
    readonly providerName: string;
    readonly reason?: string;
    readonly templateKey: string;
};
/**
 * Thrown when the runtime needs a sandbox template that `eve build` did not prepare for this
 * deployment. Run `eve build` again and deploy its output.
 */
export declare class SandboxTemplateNotProvisionedError extends Error {
    readonly providerName: string;
    /** The provider's template identifier, or the agent node id when the build recorded no artifact. */
    readonly templateKey: string;
    constructor(input: SandboxTemplateNotProvisionedInput);
    static is(error: unknown): error is SandboxTemplateNotProvisionedError;
}
export {};
