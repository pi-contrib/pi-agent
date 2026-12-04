import { type KeybindingsManager, type Theme } from "@earendil-works/pi-coding-agent";
import { type Component, type Focusable, type TUI, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import type { AgentSession, AgentSettingChangeContext, AgentSettingItem, AgentSettingOption, DelegationContext } from "./types.ts";
/**
 * Resolve the XDG JSON path for an external-agent extension's persisted settings:
 * `$XDG_CONFIG_HOME/pi/<fileName>.json` (when `XDG_CONFIG_HOME` is absolute),
 * otherwise `~/.config/pi/<fileName>.json`.
 */
export declare function resolveAgentSettingsPath(fileName: string, options?: {
    env?: NodeJS.ProcessEnv;
    home?: string;
}): string;
/**
 * Load persisted agent settings from disk. Missing files, syntax errors, and
 * non-object payloads return `undefined` so callers fall back cleanly to defaults.
 */
export declare function loadAgentSettings(filePath: string): Record<string, unknown> | undefined;
/**
 * Atomically persist agent settings to disk via sibling temp file + rename.
 * Keys with `undefined` values are omitted.
 */
export declare function saveAgentSettings(filePath: string, data: Record<string, unknown>): void;
export type LazySelectSubmenuOptions = {
    tui: TUI;
    theme: Theme;
    keybindings?: KeybindingsManager;
    title: string;
    description?: string;
    searchable?: boolean;
    loadingText: string;
    signal?: AbortSignal;
    initialOptions?: readonly AgentSettingOption[];
    getCurrentOptionValue: () => string;
    loadOptions: (signal: AbortSignal | undefined) => Promise<readonly AgentSettingOption[]>;
    onPick: (value: string) => Promise<void> | void;
    onClose: () => void;
    onError: (message: string) => void;
};
/**
 * Searchable single-select submenu for `SettingsList` that supports both instant
 * cached/static options and cancellable lazy session connection with a spinner.
 */
export declare class LazySelectSubmenu implements Component, Focusable {
    private readonly tui;
    private readonly theme;
    private readonly keybindings;
    private readonly title;
    private readonly description;
    private readonly searchable;
    private readonly loadingText;
    private readonly getCurrentOptionValue;
    private readonly onPick;
    private readonly onClose;
    private readonly onError;
    private readonly selectTheme;
    private readonly localAbort;
    private searchInput;
    private _focused;
    private disposed;
    private applying;
    private state;
    private spinnerTimer;
    private spinnerFrame;
    private currentOptionValue;
    private allOptions;
    private filteredOptions;
    private selectList;
    private selectedIndex;
    constructor(options: LazySelectSubmenuOptions);
    get focused(): boolean;
    set focused(value: boolean);
    private stopSpinner;
    dispose(): void;
    private close;
    private enterReadyState;
    private buildSelectList;
    private applyFilter;
    private moveSelection;
    handleInput(data: string): void;
    invalidate(): void;
    render(width: number): string[];
}
export type AgentSettingsPanelOptions<TSession extends AgentSession = AgentSession, TState = unknown> = {
    tui: TUI;
    theme: Theme;
    keybindings?: KeybindingsManager;
    agentName: string;
    title: string;
    description?: string;
    signal?: AbortSignal;
    getItems: () => readonly AgentSettingItem<TSession, TState>[];
    getChangeContext: (signal?: AbortSignal) => AgentSettingChangeContext<TSession, TState>;
    persist: () => void;
    onClose: () => void;
};
/**
 * Bordered settings panel built on `@earendil-works/pi-tui`'s `SettingsList`
 * with immediate inline cycling, lazy-loading searchable submenus, and live
 * cross-row value synchronization.
 */
export declare class AgentSettingsPanel<TSession extends AgentSession = AgentSession, TState = unknown> implements Component, Focusable {
    private readonly tui;
    private readonly theme;
    private readonly keybindings;
    private readonly agentName;
    private readonly title;
    private readonly description;
    private readonly signal;
    private readonly getItems;
    private readonly getChangeContext;
    private readonly persist;
    private readonly topBorder;
    private readonly bottomBorder;
    private readonly settingsList;
    private readonly settingItems;
    private _focused;
    private activeSubmenu;
    private latestDescriptors;
    constructor(options: AgentSettingsPanelOptions<TSession, TState>);
    get focused(): boolean;
    set focused(value: boolean);
    dispose(): void;
    private findDescriptor;
    private syncAllRows;
    private persistSafely;
    private applyDescriptorSelection;
    private handleCycleChange;
    private toSettingItem;
    handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined;
    handleInput(data: string): void;
    invalidate(): void;
    render(width: number): string[];
}
export type ShowAgentSettingsOptions<TSession extends AgentSession = AgentSession, TState = unknown> = {
    agentName: string;
    title: string;
    description?: string;
    blockedMessage?: string;
    signal?: AbortSignal;
    getItems: () => readonly AgentSettingItem<TSession, TState>[];
    getChangeContext: (signal?: AbortSignal) => AgentSettingChangeContext<TSession, TState>;
    persist: () => void;
};
/**
 * Open the interactive settings panel in TUI mode, or a looping direct-jump
 * `ctx.ui.select` menu in RPC / non-TUI environments. Never spawns a CLI session
 * up front; live submenus connect lazily on demand.
 */
export declare function showAgentSettings<TSession extends AgentSession = AgentSession, TState = unknown>(ctx: DelegationContext, options: ShowAgentSettingsOptions<TSession, TState>): Promise<void>;
