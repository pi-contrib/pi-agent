import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  type ExtensionContext,
  formatSize,
  truncateHead,
} from "@earendil-works/pi-coding-agent";
import { redactSecrets } from "./transport.ts";
import type { AgentSession, DelegationResult } from "./types.ts";

export const CONTEXT_MAX_CHARS = 24_000;
const CONTEXT_MESSAGE_CHARS = 4_000;
const CONTEXT_TOOL_RESULT_CHARS = 1_500;
const CONTEXT_TOOL_ARGS_CHARS = 200;

/** Minimal structural view of Pi's model-visible messages. */
type ContextMessage = {
  role?: string;
  content?: unknown;
  timestamp?: number;
  toolName?: string;
  customType?: string;
  command?: string;
  output?: string;
  exitCode?: number;
  summary?: string;
};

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
export function truncateForLlm(text: string): string {
  const truncated = truncateHead(text, {
    maxBytes: DEFAULT_MAX_BYTES,
    maxLines: DEFAULT_MAX_LINES,
  });
  if (!truncated.truncated) return truncated.content;
  return `${truncated.content}\n\n[Output truncated: ${truncated.outputLines} of ${truncated.totalLines} lines (${formatSize(truncated.outputBytes)} of ${formatSize(truncated.totalBytes)})]`;
}

function xmlAttr(name: string, value: string | undefined): string | undefined {
  return value ? `${name}="${value.replaceAll('"', "'")}"` : undefined;
}

function formatDiffStats(diff: DelegationResult["diff"]): string | undefined {
  if (!diff || (diff.added === 0 && diff.removed === 0)) return undefined;
  return `+${diff.added} -${diff.removed}`;
}

/** Format a single line listing saved/mirrored plan paths, or undefined when empty. */
export function formatPlanFilesLine(
  planFiles: readonly string[] | undefined,
  singularLabel = "Plan file",
  pluralLabel = "Plan files",
): string | undefined {
  if (!planFiles || planFiles.length === 0) return undefined;
  const label = planFiles.length === 1 ? singularLabel : pluralLabel;
  return `${label}: ${planFiles.join(", ")}`;
}

export type BuildContextContentOptions = {
  tagName: string;
  agentName: string;
  task: string;
  result: Pick<
    DelegationResult,
    | "text"
    | "model"
    | "effort"
    | "agent"
    | "mode"
    | "status"
    | "diff"
    | "steeredNotes"
    | "readOnly"
    | "planFiles"
  >;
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
export function buildContextContent(
  options: BuildContextContentOptions,
): string {
  const { tagName, agentName, task, result } = options;
  const attrMap: Record<string, string | undefined> = {
    model: result.model,
    effort: result.effort,
    agent: result.agent,
    mode: result.mode,
    ...(options.useStopReasonAttr
      ? { stopReason: result.status }
      : { status: result.status }),
    readOnly: result.readOnly && !result.mode ? "true" : undefined,
    ...options.attrs,
  };
  const attrs = Object.entries(attrMap)
    .map(([key, value]) => xmlAttr(key, value))
    .filter(Boolean)
    .join(" ");

  const metaLines: string[] = [];
  const planLine = formatPlanFilesLine(result.planFiles);
  if (planLine) metaLines.push(planLine);
  metaLines.push(...(options.metaLines ?? []));
  if (result.steeredNotes && result.steeredNotes.length > 0) {
    metaLines.push(`Steering notes: ${result.steeredNotes.join(" | ")}`);
  }
  if (result.diff && result.diff.files.length > 0) {
    const stats = formatDiffStats(result.diff);
    const fileList = result.diff.files.slice(0, 12).join(", ");
    const extra =
      result.diff.files.length > 12
        ? ` (+${result.diff.files.length - 12} more)`
        : "";
    metaLines.push(
      `Changed files${stats ? ` (${stats})` : ""}: ${fileList}${extra}`,
    );
  }

  const metaSection =
    metaLines.length > 0 ? `\n${metaLines.join("\n")}\n` : "\n";
  const statusText = options.formatStatus
    ? options.formatStatus(result.status)
    : result.status;
  const body = result.text || `(${agentName}: ${statusText}.)`;
  const openTag = attrs ? `<${tagName} ${attrs}>` : `<${tagName}>`;
  const raw = `${openTag}\nTask: ${task}${metaSection}\nResponse:\n${body}\n</${tagName}>`;
  return truncateForLlm(raw);
}

function clip(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length > max
    ? `${trimmed.slice(0, max)}\n[… ${trimmed.length - max} more chars]`
    : trimmed;
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      const block = part as { type?: string; text?: string };
      if (block.type === "text") return block.text ?? "";
      if (block.type === "image") return "[image]";
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

/** Render one conversation message as transcript text; undefined to skip it. */
function renderContextMessage(
  message: ContextMessage,
  excludeToolName: string | undefined,
  excludeCustomType: string | undefined,
): string | undefined {
  switch (message.role) {
    case "user": {
      const text = contentText(message.content);
      return text.trim()
        ? `User:\n${clip(text, CONTEXT_MESSAGE_CHARS)}`
        : undefined;
    }
    case "assistant": {
      const parts: string[] = [];
      for (const part of Array.isArray(message.content)
        ? message.content
        : []) {
        const block = part as {
          type?: string;
          text?: string;
          name?: string;
          arguments?: unknown;
        };
        if (block.type === "text" && block.text?.trim()) {
          parts.push(clip(block.text, CONTEXT_MESSAGE_CHARS));
        } else if (
          block.type === "toolCall" &&
          (!excludeToolName || block.name !== excludeToolName)
        ) {
          const args = clip(
            JSON.stringify(block.arguments ?? {}),
            CONTEXT_TOOL_ARGS_CHARS,
          ).replace(/\n\[… \d+ more chars\]$/, "…");
          parts.push(`→ ${block.name ?? "tool"} ${args}`);
        }
      }
      return parts.length > 0 ? `Pi:\n${parts.join("\n")}` : undefined;
    }
    case "toolResult": {
      if (excludeToolName && message.toolName === excludeToolName) {
        return undefined;
      }
      const text = contentText(message.content);
      return text.trim()
        ? `← ${message.toolName ?? "tool"} result:\n${clip(text, CONTEXT_TOOL_RESULT_CHARS)}`
        : undefined;
    }
    case "bashExecution": {
      const exit =
        typeof message.exitCode === "number"
          ? ` (exit ${message.exitCode})`
          : "";
      return `User ran $ ${message.command ?? ""}${exit}:\n${clip(message.output ?? "", CONTEXT_TOOL_RESULT_CHARS)}`;
    }
    case "custom": {
      if (excludeCustomType && message.customType === excludeCustomType) {
        return undefined;
      }
      const text = contentText(message.content);
      return text.trim()
        ? `Note (${message.customType ?? "extension"}):\n${clip(text, CONTEXT_TOOL_RESULT_CHARS)}`
        : undefined;
    }
    case "compactionSummary":
    case "branchSummary":
      return message.summary?.trim()
        ? `Summary of earlier conversation:\n${clip(message.summary, CONTEXT_MESSAGE_CHARS)}`
        : undefined;
    default:
      return undefined;
  }
}

/**
 * Build a bounded, redacted transcript of the Pi conversation (newest messages
 * win) to hand an external agent as background. Messages at or before
 * `sinceTimestamp` were already shared with the warm session and are skipped.
 */
export function buildContextPreamble(
  messages: readonly unknown[],
  options: ContextPreambleOptions = {},
): ContextPreamble | undefined {
  const maxChars = options.maxChars ?? CONTEXT_MAX_CHARS;
  const { excludeToolName, excludeCustomType } = options;
  const fresh = (messages as ContextMessage[]).filter(
    (message) =>
      options.sinceTimestamp === undefined ||
      typeof message.timestamp !== "number" ||
      message.timestamp > options.sinceTimestamp,
  );
  const rendered: string[] = [];
  let used = 0;
  let omitted = 0;
  let latestTimestamp: number | undefined;
  for (let i = fresh.length - 1; i >= 0; i -= 1) {
    const message = fresh[i];
    if (typeof message.timestamp === "number") {
      latestTimestamp = Math.max(latestTimestamp ?? 0, message.timestamp);
    }
    const text = renderContextMessage(
      message,
      excludeToolName,
      excludeCustomType,
    );
    if (!text) continue;
    const redacted = redactSecrets(text);
    if (used + redacted.length > maxChars) {
      omitted = fresh
        .slice(0, i + 1)
        .filter(
          (m) =>
            renderContextMessage(m, excludeToolName, excludeCustomType) !==
            undefined,
        ).length;
      break;
    }
    rendered.unshift(redacted);
    used += redacted.length + 2;
  }
  if (rendered.length === 0) return undefined;
  const header = [
    "Background from the user's Pi coding session (another coding agent working in this same repository). Use it for context only; the task that follows is what to do.",
    options.sinceTimestamp !== undefined
      ? "This continues the Pi context shared with you earlier in this session."
      : undefined,
    omitted > 0 ? `[${omitted} earlier messages omitted]` : undefined,
  ]
    .filter(Boolean)
    .join("\n");
  return {
    text: `<pi_conversation>\n${header}\n\n${rendered.join("\n\n")}\n</pi_conversation>`,
    messageCount: rendered.length,
    omittedCount: omitted,
    latestTimestamp,
  };
}

const SLASH_COMMAND_TASK_RE = /^\/[^\s/]+(?:\s|$)/;

/**
 * True when `task` begins with a single-segment slash command (e.g. `/plan foo`
 * or `/compact`), excluding file paths with interior slashes like `/etc/hosts`.
 */
export function isSlashCommandTask(task: string): boolean {
  return SLASH_COMMAND_TASK_RE.test(task.trimStart());
}

/**
 * Attach shared conversation context to `task`, if any.
 * Slash commands stay at character 0 so external CLIs still parse them, with
 * `<pi_conversation>` appended after the command line.
 */
export function withContext(
  task: string,
  preamble: ContextPreamble | undefined,
): string {
  if (!preamble) return task;
  if (isSlashCommandTask(task)) {
    return `${task}\n\n${preamble.text}`;
  }
  return `${preamble.text}\n\nTask:\n${task}`;
}

export function formatContextLine(details: {
  contextMessages?: number;
  contextOmitted?: number;
}): string | undefined {
  if (!details.contextMessages) return undefined;
  const plural = details.contextMessages === 1 ? "" : "s";
  const omitted = details.contextOmitted
    ? ` (${details.contextOmitted} older omitted)`
    : "";
  return `Shared Pi context: ${details.contextMessages} message${plural}${omitted}`;
}

/** Tracks the newest Pi message timestamp already shared with each warm session. */
export class ContextTracker<TSession extends AgentSession = AgentSession> {
  private readonly sharedThrough = new WeakMap<TSession, number>();
  private readonly excludeToolName?: string;
  private readonly excludeCustomType?: string;

  constructor(
    options: {
      excludeToolName?: string;
      excludeCustomType?: string;
    } = {},
  ) {
    this.excludeToolName = options.excludeToolName;
    this.excludeCustomType = options.excludeCustomType;
  }

  prepare(
    session: TSession,
    ctx: Partial<Pick<ExtensionContext, "sessionManager">>,
    enabled: boolean,
    readMessages?: (
      context: Partial<Pick<ExtensionContext, "sessionManager">>,
    ) => readonly unknown[],
  ): ContextPreamble | undefined {
    if (!enabled) return undefined;
    if (!session.isActive()) this.sharedThrough.delete(session);
    try {
      const messages = readMessages
        ? readMessages(ctx)
        : (ctx.sessionManager?.buildSessionProjection().messages ?? []);
      return buildContextPreamble(messages, {
        sinceTimestamp: this.sharedThrough.get(session),
        excludeToolName: this.excludeToolName,
        excludeCustomType: this.excludeCustomType,
      });
    } catch {
      return undefined;
    }
  }

  markShared(session: TSession, preamble: ContextPreamble | undefined): void {
    if (preamble?.latestTimestamp !== undefined) {
      this.sharedThrough.set(session, preamble.latestTimestamp);
    }
  }
}
