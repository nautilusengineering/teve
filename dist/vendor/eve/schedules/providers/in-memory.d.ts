import type { ScheduleProvider } from "../subscription.js";
/**
 * Options for {@link inMemoryScheduleProvider}. `now` replaces the clock, for deterministic tests.
 */
export interface InMemoryScheduleProviderOptions {
    readonly now?: () => Date;
}
/**
 * A process-local schedule provider for code-driven tests. It has no background clock, so
 * occurrences run only when `invoke` is called, and schedules are lost when the process exits.
 */
export declare function inMemoryScheduleProvider(options?: InMemoryScheduleProviderOptions): ScheduleProvider;
