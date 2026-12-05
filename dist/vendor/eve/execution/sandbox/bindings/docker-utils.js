export function expectDockerSuccess(result, action) {
    if (result.exitCode !== 0) {
        const detail = result.stderr.trim() || result.stdout.trim() || `exit code ${result.exitCode}`;
        throw new Error(`Failed to ${action}: ${detail}`);
    }
}
