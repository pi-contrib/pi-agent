import { type KeybindingsManager, type Theme } from "@earendil-works/pi-coding-agent";
import { type AutocompleteItem, type Component, type Focusable, type TUI } from "@earendil-works/pi-tui";
import type { AgentCommand, AgentCommandGroup, AgentCommandPrefix, AgentSession, DelegationContext, ResolvedAgentCommand } from "./types.ts";
/**
 * Upstream CLI commands owned by Pi (or incompatible with headless delegation)
 * excluded from discovered commands by default. Built-in commands are never filtered.
 */
export declare const DEFAULT_DENYLISTED_COMMANDS: ReadonlySet<string>;
/** Housekeeping commands that omit `<pi_conversation>` context by default. */
export declare const DEFAULT_SKIP_CONTEXT_COMMANDS: ReadonlySet<string>;
export type ParsedInlineCommand = {
    prefix: AgentCommandPrefix;
    name: string;
    token: string;
    args: string;
};
export type FilterAgentCommandsOptions = {
    /** Replaces `DEFAULT_DENYLISTED_COMMANDS` completely when provided. */
    denylist?: readonly string[];
    /** Additional bare command names to exclude from discovered commands. */
    extraDenylist?: readonly string[];
};
/** Normalize one `AgentCommand` into its canonical resolved shape, or undefined if invalid. */
export declare function normalizeAgentCommand<TSession extends AgentSession = AgentSession, TState = unknown>(command: AgentCommand<TSession, TState>, forcedGroup?: AgentCommandGroup): ResolvedAgentCommand<TSession, TState> | undefined;
/**
 * Normalize, denylist-filter (discovered only), deduplicate (built-ins win),
 * and order commands (`builtin` first, then `discovered`).
 */
export declare function filterAgentCommands<TSession extends AgentSession = AgentSession, TState = unknown>(commands: readonly AgentCommand<TSession, TState>[], options?: FilterAgentCommandsOptions): ResolvedAgentCommand<TSession, TState>[];
/**
 * Parse a leading single-segment `/cmd` or `$skill` invocation from raw slash
 * arguments. Rejects paths with interior slashes such as `/etc/hosts`.
 */
export declare function parseInlineCommand(rawArgs: string): ParsedInlineCommand | undefined;
/** True when `task` begins with a slash command that skips shared context by default (e.g. `/compact`). */
export declare function shouldSkipContextForTask(task: string, skipNames?: ReadonlySet<string>): boolean;
/**
 * Build Pi argument autocomplete items for `/<agent> /...` or `/<agent> $...`.
 * Only triggers while completing the first token (no whitespace yet).
 */
export declare function buildCommandCompletions<TSession extends AgentSession = AgentSession, TState = unknown>(commands: readonly ResolvedAgentCommand<TSession, TState>[], argumentPrefix: string): AutocompleteItem[] | null;
export type CommandPickerPanelOptions<TSession extends AgentSession = AgentSession, TState = unknown> = {
    tui: TUI;
    theme: Theme;
    keybindings: KeybindingsManager;
    title: string;
    commands: readonly ResolvedAgentCommand<TSession, TState>[];
    maxVisible?: number;
    onSelect: (command: ResolvedAgentCommand<TSession, TState>) => void;
    onCancel: () => void;
};
/** Searchable TUI command picker combining `Input` + `SelectList` + `fuzzyFilter`. */
export declare class CommandPickerPanel<TSession extends AgentSession = AgentSession, TState = unknown> implements Component, Focusable {
    private readonly tui;
    private readonly theme;
    private readonly keybindings;
    private readonly title;
    private readonly allCommands;
    private readonly maxVisible;
    private readonly onSelect;
    private readonly onCancel;
    private readonly topBorder;
    private readonly bottomBorder;
    private readonly input;
    private readonly selectTheme;
    private _focused;
    private filteredCommands;
    private selectList;
    private selectedIndex;
    constructor(options: CommandPickerPanelOptions<TSession, TState>);
    get focused(): boolean;
    set focused(value: boolean);
    private buildSelectList;
    private applyFilter;
    private moveSelection;
    handleInput(data: string): void;
    invalidate(): void;
    render(width: number): string[];
}
export type ShowCommandPickerOptions = {
    agentName: string;
    title?: string;
    blockedMessage?: string;
    signal?: AbortSignal;
};
/**
 * Show the searchable command picker in TUI mode, falling back to `ctx.ui.select`
 * in RPC / non-TUI environments. Returns `undefined` when dismissed or aborted.
 */
export declare function showCommandPicker<TSession extends AgentSession = AgentSession, TState = unknown>(ctx: DelegationContext, commands: readonly ResolvedAgentCommand<TSession, TState>[], options: ShowCommandPickerOptions): Promise<ResolvedAgentCommand<TSession, TState> | undefined>;
