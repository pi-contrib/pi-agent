import { type ChildProcessWithoutNullStreams } from "node:child_process";
import type { TurnDiffSummary } from "./types.ts";
export declare const DEFAULT_MAX_DIFF_CHARS = 100000;
/** Error raised by delegation clients, preserving whether the turn was cancelled. */
export declare class AgentError extends Error {
    readonly cancelled: boolean;
    constructor(message: string, options?: {
        cancelled?: boolean;
    });
}
export declare function isCancelledError(error: unknown): boolean;
/** Redact obvious credential shapes while preserving line structure. */
export declare function redactSecrets(text: string): string;
/** Redact obvious credential shapes and collapse to a single bounded line. */
export declare function sanitizeExcerpt(message: string, maxLength?: number): string;
/** Shorten an absolute path relative to `cwd` when inside the workspace. */
export declare function shortenPath(filePath: string, cwd: string): string;
/** Combine zero or more optional AbortSignals into a single signal. */
export declare function combineSignals(...signals: Array<AbortSignal | undefined>): AbortSignal | undefined;
/**
 * Ref-counted pausable deadline timer for long-running turns that pause while
 * waiting on interactive user approval or question prompts.
 */
export declare class PausableDeadline {
    private timer;
    private remainingMs;
    private startedAt;
    private pauseDepth;
    private onTimeout;
    private active;
    start(timeoutMs: number, onTimeout: () => void): void;
    pause(): void;
    resume(): void;
    clear(): void;
    private arm;
}
export type StdioJsonlProcessOptions = {
    command: string;
    args: string[];
    cwd: string;
    env?: NodeJS.ProcessEnv;
    stderrTailChars?: number;
    onMessage: (message: Record<string, unknown>) => void;
    onInvalidLine?: (line: string) => void;
    onStderr?: (chunk: string) => void;
    onError: (error: Error) => void;
    onExit: (code: number | null, signal: NodeJS.Signals | null) => void;
};
/**
 * Detached stdio JSONL subprocess wrapper with readline framing, bounded stderr
 * tail capture, and graceful process-group SIGTERM → SIGKILL teardown.
 */
export declare class StdioJsonlProcess {
    private readonly child;
    private readonly lines;
    private readonly exitPromise;
    private readonly stderrTailChars;
    private stderrTail;
    private closed;
    constructor(options: StdioJsonlProcessOptions);
    get pid(): number | undefined;
    getStderrTail(): string;
    isRunning(): boolean;
    write(payload: Record<string, unknown>): boolean;
    close(options?: {
        termGraceMs?: number;
        killGraceMs?: number;
    }): Promise<void>;
}
export declare function killChildGroup(child: ChildProcessWithoutNullStreams, signal: NodeJS.Signals): void;
export declare function waitForExit(exitPromise: Promise<void> | undefined, timeoutMs: number): Promise<void>;
/** Parse a unified diff into file list and added/removed line counts, bounded to `maxDiffChars`. */
export declare function parseUnifiedDiffSummary(rawDiff: string, maxDiffChars?: number): TurnDiffSummary | undefined;
