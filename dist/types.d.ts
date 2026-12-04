import type { ExtensionCommandContext, ExtensionContext, ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";
import type { PlanArtifactInput } from "./plans.ts";
export type { PlanArtifactInput };
export type DelegationPhase = "starting" | "thinking" | "message" | "tool" | "permission" | "question" | "cancelling" | "finished";
export type PlanStepStatus = "pending" | "inProgress" | "completed";
export type PlanStep = {
    step: string;
    status: PlanStepStatus;
};
export type TurnDiffSummary = {
    diff: string;
    files: string[];
    added: number;
    removed: number;
};
export type TokenUsageSummary = {
    totalTokens: number;
    inputTokens: number;
    cachedInputTokens: number;
    outputTokens: number;
    reasoningOutputTokens?: number;
};
export type ReviewTarget = {
    type: "uncommittedChanges";
} | {
    type: "baseBranch";
    branch: string;
} | {
    type: "commit";
    sha: string;
    title?: string | null;
} | {
    type: "custom";
    instructions: string;
};
export type QuestionAnswer = {
    question: string;
    answer: string;
};
/** Structured display metadata for a question-answer follow-up turn. */
export type QuestionAnswersDisplay = {
    answers: QuestionAnswer[];
    finished?: boolean;
};
export type AgentQuestionOption = {
    label: string;
    description?: string;
};
export type AgentQuestion = {
    id: string;
    question: string;
    header?: string;
    options: AgentQuestionOption[];
    multiSelect?: boolean;
    allowOther?: boolean;
    secret?: boolean;
    warning?: string;
};
export type DelegationActivity = {
    phase: DelegationPhase;
    text: string;
    model?: string;
    effort?: string;
    agent?: string;
    modeBadge?: string;
    readOnly?: boolean;
    activities: string[];
    plan?: PlanStep[];
    preview?: string;
    steerable?: boolean;
    tokenUsage?: TokenUsageSummary;
};
export type DelegationResult = {
    text: string;
    /** Protocol turn status or stop reason (e.g. "completed", "end_turn", "failed", "interrupted", "cancelled", "refusal"). */
    status: string;
    model?: string;
    modelId?: string;
    effort?: string;
    agent?: string;
    mode?: string;
    modeBadge?: string;
    readOnly?: boolean;
    activities: string[];
    plan?: PlanStep[];
    diff?: TurnDiffSummary;
    tokenUsage?: TokenUsageSummary;
    costUsd?: number;
    steeredNotes?: string[];
    planReturned?: boolean;
    /** Transient plan artifacts emitted by an adapter; materialized into `planFiles` by the runtime. */
    planArtifacts?: PlanArtifactInput[];
    /** Repo-relative `.agents/plans/...` paths persisted or mirrored for this turn. */
    planFiles?: string[];
    reviewTarget?: ReviewTarget;
    questions?: AgentQuestion[];
    durationMs: number;
};
export type DelegationToolPartialDetails = {
    partial: true;
    phase: DelegationPhase;
    statusText: string;
    model?: string;
    effort?: string;
    agent?: string;
    mode?: string;
    modeBadge?: string;
    activities: string[];
    plan?: PlanStep[];
    preview?: string;
    readOnly?: boolean;
};
/**
 * Persisted CustomMessage and tool result details.
 * Keeps both `status` and `stopReason` plus optional fields from all adapters so
 * historic Pi sessions render identically across upgrades.
 */
export type DelegationDetails = {
    partial?: false;
    delegated: true;
    task: string;
    model?: string;
    effort?: string;
    agent?: string;
    mode?: string;
    modeBadge?: string;
    status?: string;
    stopReason?: string;
    activities: string[];
    plan?: PlanStep[];
    diff?: TurnDiffSummary;
    tokenUsage?: TokenUsageSummary;
    costUsd?: number;
    steeredNotes?: string[];
    planReturned?: boolean;
    planFiles?: string[];
    contextMessages?: number;
    contextOmitted?: number;
    questionAnswers?: QuestionAnswersDisplay;
    responseText: string;
    durationMs?: number;
    readOnly?: boolean;
};
export type DelegationToolDetails = DelegationToolPartialDetails | DelegationDetails;
export type DelegationContext = Pick<ExtensionToolContext | ExtensionCommandContext, "cwd" | "ui" | "hasUI" | "signal" | "mode">;
export type ToolTimerState = {
    startedAt?: number;
    endedAt?: number;
    interval?: NodeJS.Timeout;
    missedTicks?: number;
};
export type HeaderBadgeColor = "text" | "accent" | "muted" | "dim";
export type HeaderBadge = {
    text: string;
    color: HeaderBadgeColor;
};
export interface AgentSession {
    isActive(): boolean;
    ensureConnected(onActivity?: (activity: DelegationActivity) => void, signal?: AbortSignal): Promise<void>;
    close(): Promise<void>;
    canSteerActiveTurn?(): boolean;
    steerTurn?(note: string): Promise<void>;
}
export type BaseToolParams = {
    task?: string;
    model?: string;
    readOnly?: boolean;
    newSession?: boolean;
    context?: boolean;
    review?: {
        target: "uncommittedChanges" | "baseBranch" | "commit" | "custom";
        branch?: string;
        sha?: string;
        title?: string;
        instructions?: string;
    };
};
export type RunTurnRequest<TSession extends AgentSession, TState, TToolParams extends BaseToolParams = BaseToolParams> = {
    session: TSession;
    state: TState;
    /** Prompt text (already prefixed with shared conversation context when enabled). */
    prompt: string;
    /** Original task label before context prefixing. */
    task: string;
    /** 0 for the first turn; >0 during post-turn question follow-up rounds. */
    roundIndex: number;
    source: "tool" | "slash";
    /** Tool call params when `source === "tool"`. */
    params?: TToolParams;
    /** Optional slash override passed from custom menu actions (e.g. Claude's "Plan task..."). */
    slashOverride?: unknown;
    ctx: DelegationContext;
    signal: AbortSignal | undefined;
    onActivity?: (activity: DelegationActivity) => void;
};
export type RunReviewRequest<TSession extends AgentSession, TState, TToolParams extends BaseToolParams = BaseToolParams> = {
    session: TSession;
    state: TState;
    target: ReviewTarget;
    source: "tool" | "slash";
    params?: TToolParams;
    ctx: DelegationContext;
    signal: AbortSignal | undefined;
    onActivity?: (activity: DelegationActivity) => void;
};
export type SessionSelection<TSession extends AgentSession> = {
    session: TSession;
    /** When true, the runtime closes this session in `finally` and does not update shared-context watermarks on it. */
    ephemeral?: boolean;
};
export type AgentMenuApi<TSession extends AgentSession, TState> = {
    ctx: ExtensionCommandContext;
    state: TState;
    runSlashTask(task: string, options?: {
        slashOverride?: unknown;
        initialMeta?: InitialPanelMeta;
        skipContext?: boolean;
    }): Promise<void>;
    getActiveSession(): TSession | undefined;
    /** Lazily connect and return the warm session for `ctx.cwd`. */
    ensureSession(): Promise<TSession>;
    resetSession(): Promise<void>;
};
export type AgentCommandPrefix = "/" | "$";
export type AgentCommandGroup = "builtin" | "discovered";
export type AgentCommandInput = "none" | "optional" | "required" | "custom";
export type AgentCommandApi<TSession extends AgentSession, TState> = AgentMenuApi<TSession, TState> & {
    /** Whether a warm session was already active before this command was dispatched. */
    wasSessionActive: boolean;
    /** Open the review target picker and run a code review (when `adapter.review` is configured). */
    runReviewPicker(): Promise<"continue" | "done">;
    /** Run a code review directly against a resolved target (when `adapter.review` is configured). */
    runSlashReview(target: ReviewTarget): Promise<void>;
};
export type AgentCommand<TSession extends AgentSession = AgentSession, TState = unknown> = {
    /** Canonical command name without leading prefix (leading "/" or "$" is also accepted and normalized). */
    name: string;
    /** Invocation prefix. Defaults to "/" (or inferred from leading character of `name`). */
    prefix?: AgentCommandPrefix;
    /** Optional display label override in the picker. */
    label?: string;
    /** Short human-readable description shown in the picker and completions. */
    description?: string;
    /** Argument hint shown in the picker and editor prompt (e.g. "<task>", "[focus]"). */
    argumentHint?: string;
    /** Pin built-in workflows ahead of discovered backend commands/skills. Defaults to "discovered". */
    group?: AgentCommandGroup;
    /** How arguments are collected when picked from `Commands...` (or invoked bare inline). */
    input?: AgentCommandInput;
    /** Omit `<pi_conversation>` context even when `Share Pi conversation` is On. */
    skipContext?: boolean;
    /** Optional custom execution handler; defaults to `runSlashTask` with the formatted command prompt. */
    run?(api: AgentCommandApi<TSession, TState>, args: string): Promise<"continue" | "done"> | Promise<void>;
};
export type ResolvedAgentCommand<TSession extends AgentSession = AgentSession, TState = unknown> = Omit<AgentCommand<TSession, TState>, "prefix" | "group" | "input" | "skipContext"> & {
    prefix: AgentCommandPrefix;
    /** Canonical invocation token including prefix (e.g. "/plan", "$my-skill"). */
    token: string;
    group: AgentCommandGroup;
    input: AgentCommandInput;
    skipContext: boolean;
};
export interface AgentCommandsCapability<TSession extends AgentSession, TState> {
    /** Built-in workflows available even before a session connects; never denylisted and wins collisions. */
    getBuiltinCommands?(api: {
        activeSession: TSession | undefined;
        lastKnownSession: TSession | undefined;
        state: TState;
    }): readonly AgentCommand<TSession, TState>[];
    /** Dynamically discovered commands/skills from a connected (or last-known) session. */
    getDiscoveredCommands?(session: TSession, state: TState): readonly AgentCommand<TSession, TState>[];
    /** Additional command names (without prefix, case-insensitive) to exclude from discovered commands. */
    extraDenylist?: readonly string[];
    /** Replace `DEFAULT_DENYLISTED_COMMANDS` completely (pass `[]` to disable default denylisting). */
    denylist?: readonly string[];
    /** Optional menu item label override (default: "Commands..."). */
    menuLabel?: string;
}
export type AgentSettingOption<TValue extends string = string> = {
    value: TValue;
    label: string;
    description?: string;
};
export type AgentSettingChangeContext<TSession extends AgentSession = AgentSession, TState = unknown> = {
    state: TState;
    activeSession: TSession | undefined;
    lastKnownSession: TSession | undefined;
    signal: AbortSignal | undefined;
    ensureSession: () => Promise<TSession>;
    resetSession: () => Promise<void>;
    notifyError: (message: string) => void;
};
export type AgentCycleSetting<TSession extends AgentSession = AgentSession, TState = unknown> = {
    kind: "cycle";
    id: string;
    label: string;
    description?: string;
    /** Display value shown in the SettingsList right column (matches one of `options[].label`). */
    currentValue: string;
    options: readonly AgentSettingOption[];
    onSelect(value: string, ctx: AgentSettingChangeContext<TSession, TState>): Promise<void> | void;
};
export type AgentSelectSetting<TSession extends AgentSession = AgentSession, TState = unknown> = {
    kind: "select";
    id: string;
    label: string;
    description?: string;
    /** Display value shown in the SettingsList right column (e.g. "Default (GPT-5.4)"). */
    currentValue: string;
    /** Raw option value preselected inside the submenu. */
    currentOptionValue: string;
    submenuTitle?: string;
    submenuDescription?: string;
    searchable?: boolean;
    loadingText?: string;
    /** Return options synchronously when static or cached; return `undefined` to trigger `loadOptions`. */
    getCachedOptions?(): readonly AgentSettingOption[] | undefined;
    /** Lazily connect/discover options when not cached. */
    loadOptions(api: {
        ensureSession: () => Promise<TSession>;
        signal: AbortSignal | undefined;
    }): Promise<readonly AgentSettingOption[]>;
    onSelect(value: string, ctx: AgentSettingChangeContext<TSession, TState>): Promise<void> | void;
};
export type AgentSettingItem<TSession extends AgentSession = AgentSession, TState = unknown> = AgentCycleSetting<TSession, TState> | AgentSelectSetting<TSession, TState>;
export interface AgentSettingsCapability<TSession extends AgentSession, TState> {
    title?: string;
    description?: string;
    blockedMessage?: string;
    /** Filename stem under `$XDG_CONFIG_HOME/pi/<fileName>.json` (defaults to `adapter.commandName`). */
    fileName?: string;
    /** Explicit settings file path override, or `false` to disable disk persistence (e.g. in tests). */
    filePath?: string | false;
    /** Build current settings rows synchronously without spawning a session. */
    getItems(api: {
        state: TState;
        activeSession: TSession | undefined;
        lastKnownSession: TSession | undefined;
    }): readonly AgentSettingItem<TSession, TState>[];
    /** Serialize the persisted subset of `state` to a JSON-safe object. */
    serialize(state: TState): Record<string, unknown>;
    /** Hydrate persisted settings onto a freshly created initial state (ignoring invalid/unknown fields). */
    hydrate(state: TState, data: Record<string, unknown>): void;
}
export type AgentMenuAction<TSession extends AgentSession, TState> = {
    label: string;
    run(api: AgentMenuApi<TSession, TState>): Promise<"continue" | "done">;
};
export type InitialPanelMeta = {
    startingText?: string;
    model?: string;
    effort?: string;
    agent?: string;
    modeBadge?: string;
    readOnly?: boolean;
};
export type ContextMeta = {
    attrs?: Record<string, string | undefined>;
    metaLines?: string[];
    llmPrefix?: string;
};
export interface AgentAdapter<TSession extends AgentSession, TState extends {
    shareContext: boolean;
}, TExtraParams extends Record<string, TSchema> = Record<string, never>, TToolParams extends BaseToolParams = BaseToolParams> {
    /** Display name used in headers, panels, cards, and notifications (e.g. "Codex", "Claude", "Antigravity"). */
    name: string;
    /** Slash command name without leading slash (e.g. "codex", "claude", "agy"). */
    commandName: string;
    commandDescription: string;
    /** Persisted CustomMessage type (e.g. "agy-delegation", "codex-delegation", "claude-delegation"). */
    customMessageType: string;
    /** XML tag name for silent Pi context injection (e.g. "codex_delegation"). */
    contextTagName: string;
    /** Store status into `details.stopReason` in addition to `details.status` (e.g. ACP). */
    useStopReasonField?: boolean;
    tool: {
        name: string;
        label: string;
        description: string;
        promptSnippet: string;
        promptGuidelines: string[];
        taskDescription: string;
        modelDescription?: string;
        readOnlyDescription?: string;
        newSessionDescription?: string;
        contextDescription?: string;
        extraParameters?: TExtraParams;
        /** Optional override to produce badges on the collapsed/expanded tool call header. */
        formatCallBadges?: (args: TToolParams) => HeaderBadge[];
    };
    /** Sticky per-Pi-session state factory (reset on /new, /fork, /resume, /reload, shutdown). */
    createInitialState(): TState;
    /** Create a new protocol session instance for `cwd` and `state`. */
    createSession(cwd: string, state: TState): TSession;
    /** Optional warm-session cache key (defaults to `cwd`; Claude includes sticky agent persona). */
    getSessionKey?(cwd: string, state: TState): string;
    /**
     * Optional hook for tool calls that need an ephemeral session (e.g. Claude's
     * one-off `agent` override) rather than the warm session.
     */
    acquireToolSession?(args: {
        cwd: string;
        state: TState;
        params: TToolParams;
        isReview: boolean;
        getWarmSession: () => Promise<TSession>;
    }): Promise<SessionSelection<TSession>>;
    /** Execute one delegation turn. */
    runTurn(request: RunTurnRequest<TSession, TState, TToolParams>): Promise<DelegationResult>;
    /** Optional native/isolated code review capability. */
    review?: {
        runReview(request: RunReviewRequest<TSession, TState, TToolParams>): Promise<DelegationResult>;
        /** Called when `review` is requested without `task` or with invalid fields; defaults to `resolveToolReviewTarget`. */
        getInitialPanelMeta?(session: TSession, state: TState): InitialPanelMeta;
    };
    /** Optional built-in and dynamically discovered slash/skill commands capability. */
    commands?: AgentCommandsCapability<TSession, TState>;
    /** Optional post-turn multi-round question loop (e.g. Antigravity's ask_question tool). */
    postTurnQuestions?: {
        skipAnswer: string;
        finishedNote: string;
        dismissedNote: string;
        skipLabel?: string;
        finishLabel?: string;
        blockedMessage?: string;
    };
    /** Optional mid-turn steering (`Enter` in live panel). */
    steering?: {
        promptTitle?: string;
        placeholder?: string;
    };
    /** Native `SettingsList` settings screen with XDG JSON persistence. */
    settings: AgentSettingsCapability<TSession, TState>;
    /** Status title shown in the bare `/cmd` action menu. */
    describeStatus(api: {
        activeSession: TSession | undefined;
        lastKnownSession: TSession | undefined;
        state: TState;
    }): string;
    /** Prompt title for "Delegate task..." editor in bare `/cmd` menu. */
    delegatePromptTitle?(state: TState): string;
    /** Extra actions placed between "Delegate task..." and "Run code review..."/"Settings...". */
    extraMenuActions?: Array<AgentMenuAction<TSession, TState>>;
    /** Human-readable status formatter (e.g. "Turn ended normally", "Output limit reached"). */
    formatStatus?(status: string): string;
    /** Optional metadata for silent CustomMessage XML context & LLM tool output. */
    formatContextMeta?(result: DelegationResult): ContextMeta;
    /** Optional initial live-panel metadata shown while the session connects. */
    getInitialPanelMeta?(session: TSession, state: TState, slashOverride?: unknown): InitialPanelMeta;
    /** Optional hook to read session projection context (for testing / customization). */
    getSessionMessages?: (ctx: Partial<Pick<ExtensionContext, "sessionManager">>) => readonly unknown[];
}
