import type { SandboxSession } from "@nautilusengineering/teve/sandbox";
/** The person a commit or pull request is created for. */
export interface GitHubCoAuthor {
    readonly email: string;
    readonly name: string;
    /**
     * One Markdown line that ends every comment, review, review reply, and
     * closing or reopening comment the turn posts, such as
     * `<sub>Sent using V</sub>`. When it is set, a command that would post a
     * comment the footer cannot be added to is refused. Omit it to keep the
     * `Co-authored-by` trailer on comments and reviews.
     */
    readonly commentFooter?: string;
}
export interface CommandAttribution {
    readonly footer: string | null;
    readonly trailer: string;
}
export type BodyFileRead = {
    readonly status: "ok";
    readonly content: string;
} | {
    readonly status: "missing";
} | {
    readonly status: "too-large";
};
export interface BodyFiles {
    read(path: string, maxBytes?: number): PromiseLike<BodyFileRead>;
    write(content: string, nearPath?: string): PromiseLike<string>;
}
export declare const MAX_ATTRIBUTION_FILE_BYTES: number;
export declare function readSandboxFileWithinLimit(sandbox: Pick<SandboxSession, "readFile">, path: string, maxBytes?: number, signal?: AbortSignal): Promise<BodyFileRead>;
export declare function coAuthorTrailer(coAuthor: GitHubCoAuthor): string;
export declare function commentFooter(coAuthor: GitHubCoAuthor): string | null;
export declare function withTrailer(body: string, trailer: string): string;
export declare function withFooter(body: string, footer: string): string;
export declare function isAttributable(argv: readonly string[]): boolean;
export declare function attributeCommand(argv: readonly string[], attribution: CommandAttribution, files: BodyFiles, workingDirectory: string): Promise<string[] | {
    readonly refused: string;
}>;
