/** The Connect-brokered `gh` tool, bound to the `eve/extensions/git` mount's `github` config. */
export declare const gh: import("../../../../define.js").ToolDefinition<{
    command: string;
    repository?: string | undefined;
    description: string;
    workingDirectory?: string | undefined;
}, import("./extension/lib/github-shell.js").GitHubShellOutput>;
