import { type KeybindingsManager, type Theme } from "@earendil-works/pi-coding-agent";
import { type Component, type TUI } from "@earendil-works/pi-tui";
import { type AskContext, type QuestionSchema } from "@pi-contrib/pi-tui";
import type { BaseToolParams, DelegationActivity, DelegationContext, DelegationDetails, DelegationResult, DelegationToolDetails, HeaderBadge, InitialPanelMeta, PlanStep, QuestionAnswersDisplay, TokenUsageSummary, ToolTimerState, TurnDiffSummary } from "./types.ts";
export declare function formatDuration(ms: number): string;
export declare function formatCompactLine(text: string, maxLength?: number): string;
export declare function formatModelBadge(model: string | undefined, effort: string | undefined): string | undefined;
export declare function formatAgentBadge(agent: string | undefined): string | undefined;
export declare function formatTokenCount(tokenUsage: TokenUsageSummary | undefined): string | undefined;
export declare function formatCostUsd(costUsd: number | undefined): string | undefined;
export declare function formatDiffBadge(diff: TurnDiffSummary | undefined): string | undefined;
export declare function formatPlanStepLine(step: PlanStep): string;
export declare function formatBoundedDiffMarkdown(diffText: string, maxLines?: number): string;
/**
 * Lines for the "▸ task" row of the live panel and result card. A follow-up
 * built from question answers renders as a numbered list from structured
 * metadata; other tasks stay a single line.
 */
export declare function formatTaskLines(task: string, questionAnswers?: QuestionAnswersDisplay, options?: {
    maxLength?: number;
    maxItems?: number;
}): string[];
export type HeaderColor = "success" | "warning" | "error";
export declare function delegationHeader(status: string | undefined, failed: boolean): {
    icon: string;
    label: string;
    color: HeaderColor;
};
/** Width-cached Markdown preview component truncated to `maxVisualLines`. */
export declare class MarkdownPreviewComponent implements Component {
    private readonly markdown;
    private readonly maxVisualLines;
    private readonly formatHint;
    private cachedWidth;
    private cachedLines;
    constructor(text: string, theme: Theme, maxVisualLines: number, formatHint: (hidden: number) => string);
    invalidate(): void;
    render(width: number): string[];
}
export type AgentLivePanelOptions = {
    tui: TUI;
    theme: Theme;
    keybindings: KeybindingsManager;
    agentName: string;
    task: string;
    initial?: InitialPanelMeta;
    questionAnswers?: QuestionAnswersDisplay;
    onCancel: () => void;
    onSteer?: () => void;
};
/** Unified live streaming delegation panel for `/cmd` runs in TUI mode. */
export declare class AgentLivePanel implements Component {
    private static readonly SPINNER;
    private readonly tui;
    private readonly theme;
    private readonly keybindings;
    private readonly agentName;
    private readonly task;
    private readonly questionAnswers?;
    private readonly onCancel;
    private readonly onSteer?;
    private readonly startedAt;
    private readonly timer;
    private readonly topBorder;
    private readonly bottomBorder;
    private frame;
    private expanded;
    private activity;
    constructor(options: AgentLivePanelOptions);
    update(activity: DelegationActivity): void;
    handleInput(data: string): void;
    invalidate(): void;
    dispose(): void;
    render(width: number): string[];
}
export declare function renderMessageCard(details: DelegationDetails, options: {
    agentName: string;
    expanded: boolean;
    outputPad: number;
    expandHint: string;
    theme: Theme;
    formatStatus?: (status: string) => string;
}): Component;
/**
 * Leak-safe live timer for streaming tool results. Each render resets
 * `missedTicks`; if ticks stop triggering renders (unmounted/abandoned call),
 * the interval self-clears automatically.
 */
export declare function getToolTimerText(state: ToolTimerState, isPartial: boolean, isError: boolean, durationMs: number | undefined, invalidate: () => void): string | undefined;
export declare function renderToolCall<TArgs extends BaseToolParams>(toolName: string, args: TArgs, theme: Theme, context: {
    executionStarted: boolean;
    expanded: boolean;
    state: ToolTimerState;
}, formatCallBadges?: (args: TArgs) => HeaderBadge[]): Component;
export declare function renderToolResult(result: {
    content: Array<{
        type: string;
        text?: string;
    }>;
    details?: DelegationToolDetails;
}, options: {
    expanded: boolean;
    isPartial: boolean;
}, theme: Theme, context: {
    state: ToolTimerState;
    isError: boolean;
    durationMs?: number;
    invalidate: () => void;
    keyHint: (action: "app.tools.expand", description: string) => string;
}, formatStatus?: (status: string) => string): Component;
export declare function printDelegationResult(options: {
    agentName: string;
    result: DelegationResult;
    responseText: string;
    hasContext: boolean;
    formatStatus?: (status: string) => string;
}): void;
/** Open a `@pi-contrib/pi-tui` `form` layout settings screen with RPC fallback. */
export declare function openAgentSettingsForm(ctx: AskContext, fields: QuestionSchema, options: {
    title: string;
    description?: string;
    blockedMessage?: string;
    signal?: AbortSignal;
}): Promise<Record<string, unknown> | undefined>;
/** Present a permission/approval selection prompt in Pi with `blockedKind: "permission"`. */
export declare function promptPermissionSelect<TDecision>(ctx: DelegationContext, options: {
    title: string;
    detail?: string;
    choices: ReadonlyArray<{
        label: string;
        decision: TDecision;
    }>;
    signal: AbortSignal | undefined;
    readOnly?: boolean;
    onAborted: TDecision;
    onDenied: TDecision;
}): Promise<TDecision>;
