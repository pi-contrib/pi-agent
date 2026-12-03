import { type ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AgentSession, DelegationResult } from "./types.ts";
export declare const CONTEXT_MAX_CHARS = 24000;
export type ContextPreamble = {
    text: string;
    messageCount: number;
    omittedCount: number;
    latestTimestamp?: number;
};
export type ContextPreambleOptions = {
    maxChars?: number;
    sinceTimestamp?: number;
    /** Skip tool calls and tool results matching this tool name (the agent already saw its own turns). */
    excludeToolName?: string;
    /** Skip custom messages matching this customType (the agent already saw its own slash turns). */
    excludeCustomType?: string;
};
/** Truncate output safely to Pi's default LLM byte and line limits. */
export declare function truncateForLlm(text: string): string;
/** Format a single line listing saved/mirrored plan paths, or undefined when empty. */
export declare function formatPlanFilesLine(planFiles: readonly string[] | undefined, singularLabel?: string, pluralLabel?: string): string | undefined;
export type BuildContextContentOptions = {
    tagName: string;
    agentName: string;
    task: string;
    result: Pick<DelegationResult, "text" | "model" | "effort" | "agent" | "mode" | "status" | "diff" | "steeredNotes" | "readOnly" | "planFiles">;
    /** Explicit XML attributes; overrides default status/model/effort/readOnly attributes when provided. */
    attrs?: Record<string, string | undefined>;
    /** Extra metadata lines prepended before `Response:`. */
    metaLines?: string[];
    /** Optional status formatter for empty responses. */
    formatStatus?: (status: string) => string;
    /** Use `stopReason="..."` instead of `status="..."` in the XML tag (e.g. ACP). */
    useStopReasonAttr?: boolean;
};
/** Build a safe, size-bounded XML delegation record for Pi's LLM context. */
export declare function buildContextContent(options: BuildContextContentOptions): string;
/**
 * Build a bounded, redacted transcript of the Pi conversation (newest messages
 * win) to hand an external agent as background. Messages at or before
 * `sinceTimestamp` were already shared with the warm session and are skipped.
 */
export declare function buildContextPreamble(messages: readonly unknown[], options?: ContextPreambleOptions): ContextPreamble | undefined;
/**
 * True when `task` begins with a single-segment slash command (e.g. `/plan foo`
 * or `/compact`), excluding file paths with interior slashes like `/etc/hosts`.
 */
export declare function isSlashCommandTask(task: string): boolean;
/**
 * Attach shared conversation context to `task`, if any.
 * Slash commands stay at character 0 so external CLIs still parse them, with
 * `<pi_conversation>` appended after the command line.
 */
export declare function withContext(task: string, preamble: ContextPreamble | undefined): string;
export declare function formatContextLine(details: {
    contextMessages?: number;
    contextOmitted?: number;
}): string | undefined;
/** Tracks the newest Pi message timestamp already shared with each warm session. */
export declare class ContextTracker<TSession extends AgentSession = AgentSession> {
    private readonly sharedThrough;
    private readonly excludeToolName?;
    private readonly excludeCustomType?;
    constructor(options?: {
        excludeToolName?: string;
        excludeCustomType?: string;
    });
    prepare(session: TSession, ctx: Partial<Pick<ExtensionContext, "sessionManager">>, enabled: boolean, readMessages?: (context: Partial<Pick<ExtensionContext, "sessionManager">>) => readonly unknown[]): ContextPreamble | undefined;
    markShared(session: TSession, preamble: ContextPreamble | undefined): void;
}
