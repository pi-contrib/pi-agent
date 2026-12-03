import { spawn } from "node:child_process";
import { relative } from "node:path";
import { createInterface } from "node:readline";
export const DEFAULT_MAX_DIFF_CHARS = 100_000;
const DEFAULT_TERM_GRACE_MS = 1_000;
const DEFAULT_KILL_GRACE_MS = 2_000;
const DEFAULT_STDERR_TAIL_CHARS = 2_000;
/** Error raised by delegation clients, preserving whether the turn was cancelled. */
export class AgentError extends Error {
    cancelled;
    constructor(message, options) {
        super(message);
        this.name = "AgentError";
        this.cancelled = options?.cancelled ?? false;
    }
}
export function isCancelledError(error) {
    return ((error instanceof AgentError && error.cancelled) ||
        (typeof error === "object" &&
            error !== null &&
            "cancelled" in error &&
            error.cancelled === true));
}
/** Redact obvious credential shapes while preserving line structure. */
export function redactSecrets(text) {
    return text
        .replace(/ya29\.[A-Za-z0-9._-]+/g, "ya29.<redacted>")
        .replace(/AIza[0-9A-Za-z_-]{10,}/g, "AIza<redacted>")
        .replace(/sk-ant-[A-Za-z0-9_-]{10,}/g, "sk-ant-<redacted>")
        .replace(/sk-(?!ant-<redacted>)[A-Za-z0-9_-]{10,}/g, "sk-<redacted>")
        .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer <redacted>")
        .replace(/oauth[^\s]*token[^\s]*/gi, "<redacted>");
}
/** Redact obvious credential shapes and collapse to a single bounded line. */
export function sanitizeExcerpt(message, maxLength = 120) {
    const oneLine = redactSecrets(message).replace(/\s+/g, " ").trim();
    return oneLine.length > maxLength
        ? `${oneLine.slice(0, Math.max(0, maxLength - 3))}...`
        : oneLine;
}
/** Shorten an absolute path relative to `cwd` when inside the workspace. */
export function shortenPath(filePath, cwd) {
    const rel = relative(cwd, filePath);
    return rel && !rel.startsWith("..") && !rel.startsWith("/") ? rel : filePath;
}
/** Combine zero or more optional AbortSignals into a single signal. */
export function combineSignals(...signals) {
    const present = signals.filter((s) => s !== undefined);
    if (present.length === 0)
        return undefined;
    if (present.length === 1)
        return present[0];
    return AbortSignal.any(present);
}
/**
 * Ref-counted pausable deadline timer for long-running turns that pause while
 * waiting on interactive user approval or question prompts.
 */
export class PausableDeadline {
    timer;
    remainingMs = 0;
    startedAt = 0;
    pauseDepth = 0;
    onTimeout;
    active = false;
    start(timeoutMs, onTimeout) {
        this.clear();
        this.remainingMs = Math.max(1, timeoutMs);
        this.onTimeout = onTimeout;
        this.active = true;
        this.pauseDepth = 0;
        this.arm();
    }
    pause() {
        this.pauseDepth += 1;
        if (!this.active || this.pauseDepth !== 1)
            return;
        if (this.timer !== undefined) {
            clearTimeout(this.timer);
            this.timer = undefined;
            const elapsed = Date.now() - this.startedAt;
            this.remainingMs = Math.max(1_000, this.remainingMs - elapsed);
        }
    }
    resume() {
        this.pauseDepth = Math.max(0, this.pauseDepth - 1);
        if (!this.active || this.pauseDepth !== 0 || this.timer !== undefined) {
            return;
        }
        this.arm();
    }
    clear() {
        this.active = false;
        this.pauseDepth = 0;
        this.onTimeout = undefined;
        if (this.timer !== undefined) {
            clearTimeout(this.timer);
            this.timer = undefined;
        }
    }
    arm() {
        this.startedAt = Date.now();
        const callback = this.onTimeout;
        this.timer = setTimeout(() => {
            this.timer = undefined;
            this.active = false;
            callback?.();
        }, this.remainingMs);
        this.timer.unref();
    }
}
/**
 * Detached stdio JSONL subprocess wrapper with readline framing, bounded stderr
 * tail capture, and graceful process-group SIGTERM → SIGKILL teardown.
 */
export class StdioJsonlProcess {
    child;
    lines;
    exitPromise;
    stderrTailChars;
    stderrTail = "";
    closed = false;
    constructor(options) {
        this.stderrTailChars = options.stderrTailChars ?? DEFAULT_STDERR_TAIL_CHARS;
        const child = spawn(options.command, options.args, {
            cwd: options.cwd,
            env: options.env,
            stdio: ["pipe", "pipe", "pipe"],
            detached: process.platform !== "win32",
        });
        this.child = child;
        child.stdin.on("error", () => {
            /* ignore EPIPE when the subprocess exits early */
        });
        child.stderr.on("data", (chunk) => {
            const text = chunk.toString("utf8");
            this.stderrTail = (this.stderrTail + text).slice(-this.stderrTailChars);
            options.onStderr?.(text);
        });
        this.lines = createInterface({
            input: child.stdout,
            crlfDelay: Number.POSITIVE_INFINITY,
        });
        this.lines.on("line", (line) => {
            const trimmed = line.trim();
            if (!trimmed)
                return;
            let parsed;
            try {
                parsed = JSON.parse(trimmed);
            }
            catch {
                options.onInvalidLine?.(trimmed);
                return;
            }
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                options.onMessage(parsed);
            }
        });
        this.exitPromise = new Promise((resolve) => {
            child.once("exit", () => resolve());
            child.once("error", () => resolve());
        });
        child.once("error", (error) => {
            if (!this.closed)
                options.onError(error);
        });
        child.once("exit", (code, signal) => {
            this.lines.close();
            if (!this.closed)
                options.onExit(code, signal);
        });
    }
    get pid() {
        return this.child.pid;
    }
    getStderrTail() {
        return this.stderrTail;
    }
    isRunning() {
        return !this.closed && this.child.exitCode === null;
    }
    write(payload) {
        if (this.closed || this.child.exitCode !== null)
            return false;
        try {
            this.child.stdin.write(`${JSON.stringify(payload)}\n`);
            return true;
        }
        catch {
            return false;
        }
    }
    async close(options) {
        if (this.closed)
            return;
        this.closed = true;
        const termGraceMs = options?.termGraceMs ?? DEFAULT_TERM_GRACE_MS;
        const killGraceMs = options?.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
        this.lines.close();
        try {
            this.child.stdin.end();
        }
        catch {
            /* ignore already-closed stdin */
        }
        if (this.child.exitCode === null) {
            killChildGroup(this.child, "SIGTERM");
            await waitForExit(this.exitPromise, termGraceMs);
        }
        if (this.child.exitCode === null) {
            killChildGroup(this.child, "SIGKILL");
            await waitForExit(this.exitPromise, killGraceMs);
        }
    }
}
export function killChildGroup(child, signal) {
    if (process.platform === "win32") {
        child.kill();
        return;
    }
    try {
        if (child.pid === undefined)
            throw new Error("missing child pid");
        process.kill(-child.pid, signal);
    }
    catch {
        child.kill(signal);
    }
}
export async function waitForExit(exitPromise, timeoutMs) {
    if (!exitPromise)
        return;
    let timer;
    await Promise.race([
        exitPromise,
        new Promise((resolve) => {
            timer = setTimeout(resolve, timeoutMs);
            timer.unref();
        }),
    ]);
    if (timer !== undefined)
        clearTimeout(timer);
}
/** Parse a unified diff into file list and added/removed line counts, bounded to `maxDiffChars`. */
export function parseUnifiedDiffSummary(rawDiff, maxDiffChars = DEFAULT_MAX_DIFF_CHARS) {
    const trimmed = rawDiff.trim();
    if (!trimmed)
        return undefined;
    const bounded = rawDiff.length > maxDiffChars
        ? `${rawDiff.slice(0, maxDiffChars)}\n[diff truncated]`
        : rawDiff;
    const fileSet = new Set();
    let added = 0;
    let removed = 0;
    for (const line of bounded.split("\n")) {
        if (line.startsWith("diff --git ")) {
            const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
            if (match?.[2]) {
                fileSet.add(match[2]);
            }
            continue;
        }
        if (line.startsWith("+++ ")) {
            const candidate = line.slice(4).trim();
            if (candidate && candidate !== "/dev/null") {
                fileSet.add(candidate.replace(/^b\//, ""));
            }
            continue;
        }
        if (line.startsWith("--- "))
            continue;
        if (line.startsWith("+"))
            added += 1;
        else if (line.startsWith("-"))
            removed += 1;
    }
    return {
        diff: bounded,
        files: [...fileSet],
        added,
        removed,
    };
}
