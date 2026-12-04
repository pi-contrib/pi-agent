import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { DynamicBorder, } from "@earendil-works/pi-coding-agent";
import { fuzzyFilter, getKeybindings, Input, SelectList, SettingsList, truncateToWidth, } from "@earendil-works/pi-tui";
import { combineSignals, isCancelledError } from "./transport.js";
const SETTINGS_MAX_VISIBLE = 10;
const SUBMENU_MAX_VISIBLE = 10;
const SEARCH_THRESHOLD = 10;
const SPINNER_FRAMES = ["⣾", "⣽", "⣻", "⢿", "⡿", "⣟", "⣯", "⣷"];
function isPlainRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
/**
 * Resolve the XDG JSON path for an external-agent extension's persisted settings:
 * `$XDG_CONFIG_HOME/pi/<fileName>.json` (when `XDG_CONFIG_HOME` is absolute),
 * otherwise `~/.config/pi/<fileName>.json`.
 */
export function resolveAgentSettingsPath(fileName, options = {}) {
    const env = options.env ?? process.env;
    const home = options.home ?? homedir();
    const configHome = env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME)
        ? env.XDG_CONFIG_HOME
        : join(home, ".config");
    return join(configHome, "pi", `${fileName}.json`);
}
/**
 * Load persisted agent settings from disk. Missing files, syntax errors, and
 * non-object payloads return `undefined` so callers fall back cleanly to defaults.
 */
export function loadAgentSettings(filePath) {
    try {
        const parsed = JSON.parse(readFileSync(filePath, "utf8"));
        return isPlainRecord(parsed) ? parsed : undefined;
    }
    catch {
        return undefined;
    }
}
/**
 * Atomically persist agent settings to disk via sibling temp file + rename.
 * Keys with `undefined` values are omitted.
 */
export function saveAgentSettings(filePath, data) {
    const cleaned = Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined));
    mkdirSync(dirname(filePath), { recursive: true });
    const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    try {
        writeFileSync(tempPath, `${JSON.stringify(cleaned, null, 2)}\n`, "utf8");
        renameSync(tempPath, filePath);
    }
    catch (error) {
        try {
            rmSync(tempPath, { force: true });
        }
        catch {
            // Ignore cleanup failures.
        }
        throw error;
    }
}
function matchesKeybinding(keybindings, data, action) {
    return Boolean(keybindings?.matches?.(data, action) ||
        getKeybindings().matches(data, action));
}
function buildSettingsListTheme(theme) {
    return {
        label: (text, selected) => (selected ? theme.fg("accent", text) : text),
        value: (text, selected) => selected ? theme.fg("accent", text) : theme.fg("muted", text),
        description: (text) => theme.fg("dim", text),
        cursor: theme.fg("accent", "→ "),
        hint: (text) => theme.fg("dim", text),
    };
}
function buildSelectListTheme(theme) {
    return {
        selectedPrefix: (text) => theme.fg("accent", text),
        selectedText: (text) => theme.bold(theme.fg("accent", text)),
        description: (text) => theme.fg("muted", text),
        scrollInfo: (text) => theme.fg("dim", text),
        noMatch: (text) => theme.fg("dim", text),
    };
}
/**
 * Searchable single-select submenu for `SettingsList` that supports both instant
 * cached/static options and cancellable lazy session connection with a spinner.
 */
export class LazySelectSubmenu {
    tui;
    theme;
    keybindings;
    title;
    description;
    searchable;
    loadingText;
    getCurrentOptionValue;
    onPick;
    onClose;
    onError;
    selectTheme;
    localAbort = new AbortController();
    searchInput;
    _focused = false;
    disposed = false;
    applying = false;
    state = "loading";
    spinnerTimer;
    spinnerFrame = 0;
    currentOptionValue = "";
    allOptions = [];
    filteredOptions = [];
    selectList;
    selectedIndex = 0;
    constructor(options) {
        this.tui = options.tui;
        this.theme = options.theme;
        this.keybindings = options.keybindings;
        this.title = options.title;
        this.description = options.description;
        this.searchable = options.searchable;
        this.loadingText = options.loadingText;
        this.getCurrentOptionValue = options.getCurrentOptionValue;
        this.onPick = options.onPick;
        this.onClose = options.onClose;
        this.onError = options.onError;
        this.selectTheme = buildSelectListTheme(options.theme);
        if (options.initialOptions !== undefined) {
            this.enterReadyState(options.initialOptions);
            return;
        }
        this.spinnerTimer = setInterval(() => {
            this.spinnerFrame += 1;
            this.tui.requestRender();
        }, 120);
        this.spinnerTimer.unref();
        const combinedSignal = combineSignals(this.localAbort.signal, options.signal);
        Promise.resolve()
            .then(() => {
            combinedSignal?.throwIfAborted();
            return options.loadOptions(combinedSignal);
        })
            .then((loaded) => {
            if (this.disposed)
                return;
            combinedSignal?.throwIfAborted();
            this.stopSpinner();
            this.enterReadyState(loaded);
            this.tui.requestRender();
        })
            .catch((error) => {
            this.stopSpinner();
            if (this.disposed)
                return;
            if (!this.localAbort.signal.aborted &&
                !options.signal?.aborted &&
                !isCancelledError(error)) {
                this.onError(error instanceof Error
                    ? error.message
                    : "Failed to load setting options.");
            }
            this.close();
            this.tui.requestRender();
        });
    }
    get focused() {
        return this._focused;
    }
    set focused(value) {
        this._focused = value;
        if (this.searchInput) {
            this.searchInput.focused = value && this.state === "ready";
        }
    }
    stopSpinner() {
        if (this.spinnerTimer) {
            clearInterval(this.spinnerTimer);
            this.spinnerTimer = undefined;
        }
    }
    dispose() {
        if (this.disposed)
            return;
        this.disposed = true;
        this.localAbort.abort();
        this.stopSpinner();
    }
    close() {
        if (this.disposed)
            return;
        this.dispose();
        this.onClose();
    }
    enterReadyState(options) {
        this.state = "ready";
        if (this.searchable || options.length > SEARCH_THRESHOLD) {
            this.searchInput = new Input({
                prompt: this.theme.fg("accent", "› "),
                placeholder: "Type to filter...",
                placeholderStyle: (text) => this.theme.fg("dim", text),
            });
        }
        this.currentOptionValue = this.getCurrentOptionValue();
        this.allOptions = options;
        this.filteredOptions = options;
        const preselected = options.findIndex((opt) => opt.value === this.currentOptionValue);
        this.selectedIndex = Math.max(preselected, 0);
        this.selectList = this.buildSelectList(this.filteredOptions, this.selectedIndex);
        if (this.searchInput) {
            this.searchInput.focused = this._focused;
        }
    }
    buildSelectList(options, selectedIndex) {
        const items = options.map((opt) => ({
            value: opt.value,
            label: opt.value === this.currentOptionValue
                ? `✓ ${opt.label}`
                : `  ${opt.label}`,
            ...(opt.description ? { description: opt.description } : {}),
        }));
        const list = new SelectList(items, Math.min(Math.max(items.length, 1), SUBMENU_MAX_VISIBLE), this.selectTheme, {
            minPrimaryColumnWidth: 14,
            maxPrimaryColumnWidth: 36,
        });
        if (items.length > 0) {
            list.setSelectedIndex(Math.max(0, Math.min(items.length - 1, selectedIndex)));
        }
        return list;
    }
    applyFilter() {
        const query = this.searchInput?.getValue().trim() ?? "";
        this.filteredOptions =
            query.length === 0
                ? this.allOptions
                : fuzzyFilter([...this.allOptions], query, (opt) => `${opt.label} ${opt.description ?? ""} ${opt.value}`);
        const preselected = query.length === 0
            ? this.filteredOptions.findIndex((opt) => opt.value === this.currentOptionValue)
            : 0;
        this.selectedIndex = Math.max(preselected, 0);
        this.selectList = this.buildSelectList(this.filteredOptions, this.selectedIndex);
    }
    moveSelection(nextIndex, wrap) {
        const count = this.filteredOptions.length;
        if (count === 0 || !this.selectList)
            return;
        const resolved = wrap
            ? ((nextIndex % count) + count) % count
            : Math.max(0, Math.min(count - 1, nextIndex));
        this.selectedIndex = resolved;
        this.selectList.setSelectedIndex(resolved);
        this.tui.requestRender();
    }
    handleInput(data) {
        if (this.disposed)
            return;
        if (matchesKeybinding(this.keybindings, data, "tui.select.cancel")) {
            this.close();
            this.tui.requestRender();
            return;
        }
        if (this.state === "loading" || this.applying) {
            return;
        }
        if (matchesKeybinding(this.keybindings, data, "tui.select.confirm") ||
            data === "\r" ||
            data === "\n") {
            const picked = this.filteredOptions[this.selectedIndex];
            if (!picked) {
                this.close();
                this.tui.requestRender();
                return;
            }
            try {
                const result = this.onPick(picked.value);
                if (result && typeof result.then === "function") {
                    this.applying = true;
                    result
                        .then(() => {
                        if (!this.disposed) {
                            this.close();
                            this.tui.requestRender();
                        }
                    })
                        .catch((error) => {
                        if (!this.disposed) {
                            if (!isCancelledError(error)) {
                                this.onError(error instanceof Error
                                    ? error.message
                                    : "Failed to apply setting.");
                            }
                            this.close();
                            this.tui.requestRender();
                        }
                    });
                    return;
                }
                this.close();
                this.tui.requestRender();
            }
            catch (error) {
                if (!isCancelledError(error)) {
                    this.onError(error instanceof Error ? error.message : "Failed to apply setting.");
                }
                this.close();
                this.tui.requestRender();
            }
            return;
        }
        if (matchesKeybinding(this.keybindings, data, "tui.select.up")) {
            this.moveSelection(this.selectedIndex - 1, true);
            return;
        }
        if (matchesKeybinding(this.keybindings, data, "tui.select.down")) {
            this.moveSelection(this.selectedIndex + 1, true);
            return;
        }
        if (matchesKeybinding(this.keybindings, data, "tui.select.pageUp")) {
            this.moveSelection(this.selectedIndex - SUBMENU_MAX_VISIBLE, false);
            return;
        }
        if (matchesKeybinding(this.keybindings, data, "tui.select.pageDown")) {
            this.moveSelection(this.selectedIndex + SUBMENU_MAX_VISIBLE, false);
            return;
        }
        if (this.searchInput) {
            const prev = this.searchInput.getValue();
            this.searchInput.handleInput(data);
            if (this.searchInput.getValue() !== prev) {
                this.applyFilter();
            }
            this.tui.requestRender();
        }
    }
    invalidate() {
        this.searchInput?.invalidate();
        this.selectList?.invalidate();
    }
    render(width) {
        const safeWidth = Math.max(10, width);
        const lines = [
            truncateToWidth(this.theme.bold(this.theme.fg("accent", this.title)), safeWidth),
        ];
        if (this.description) {
            lines.push(truncateToWidth(this.theme.fg("muted", this.description), safeWidth));
        }
        if (this.state === "loading") {
            const spinner = this.theme.fg("accent", SPINNER_FRAMES[this.spinnerFrame % SPINNER_FRAMES.length]);
            lines.push("");
            lines.push(truncateToWidth(`  ${spinner} ${this.theme.fg("muted", this.loadingText)}`, safeWidth));
            lines.push("");
            lines.push(truncateToWidth(this.theme.fg("dim", "  Esc to cancel"), safeWidth));
            return lines;
        }
        if (this.searchInput) {
            lines.push("");
            for (const line of this.searchInput.render(safeWidth)) {
                lines.push(truncateToWidth(line, safeWidth));
            }
        }
        lines.push("");
        if (this.selectList) {
            for (const line of this.selectList.render(safeWidth)) {
                lines.push(truncateToWidth(line, safeWidth));
            }
        }
        lines.push("");
        const hint = this.searchInput
            ? "  Type to filter · ↑↓ navigate · Enter select · Esc back"
            : "  ↑↓ navigate · Enter select · Esc back";
        lines.push(truncateToWidth(this.theme.fg("dim", hint), safeWidth));
        return lines;
    }
}
/**
 * Bordered settings panel built on `@earendil-works/pi-tui`'s `SettingsList`
 * with immediate inline cycling, lazy-loading searchable submenus, and live
 * cross-row value synchronization.
 */
export class AgentSettingsPanel {
    tui;
    theme;
    keybindings;
    agentName;
    title;
    description;
    signal;
    getItems;
    getChangeContext;
    persist;
    topBorder;
    bottomBorder;
    settingsList;
    settingItems;
    _focused = false;
    activeSubmenu;
    latestDescriptors;
    constructor(options) {
        this.tui = options.tui;
        this.theme = options.theme;
        this.keybindings = options.keybindings;
        this.agentName = options.agentName;
        this.title = options.title;
        this.description = options.description;
        this.signal = options.signal;
        this.getItems = options.getItems;
        this.getChangeContext = options.getChangeContext;
        this.persist = options.persist;
        const borderColor = (text) => options.theme.fg("accent", text);
        this.topBorder = new DynamicBorder(borderColor);
        this.bottomBorder = new DynamicBorder(borderColor);
        this.latestDescriptors = options.getItems();
        this.settingItems = this.latestDescriptors.map((descriptor) => this.toSettingItem(descriptor));
        this.settingsList = new SettingsList(this.settingItems, SETTINGS_MAX_VISIBLE, buildSettingsListTheme(options.theme), (id, newLabel) => this.handleCycleChange(id, newLabel), () => options.onClose(), { enableSearch: false });
    }
    get focused() {
        return this._focused;
    }
    set focused(value) {
        this._focused = value;
        if (this.activeSubmenu) {
            this.activeSubmenu.focused = value;
        }
    }
    dispose() {
        this.activeSubmenu?.dispose();
        this.activeSubmenu = undefined;
    }
    findDescriptor(id) {
        return this.latestDescriptors.find((item) => item.id === id);
    }
    syncAllRows() {
        this.latestDescriptors = this.getItems();
        for (const descriptor of this.latestDescriptors) {
            this.settingsList.updateValue(descriptor.id, descriptor.currentValue);
            const target = this.settingItems.find((entry) => entry.id === descriptor.id);
            if (target) {
                target.description = descriptor.description;
                if (descriptor.kind === "cycle") {
                    target.values = descriptor.options.map((opt) => opt.label);
                }
            }
        }
    }
    persistSafely(ctx) {
        try {
            this.persist();
        }
        catch (error) {
            ctx.notifyError(error instanceof Error
                ? error.message
                : `Failed to save ${this.agentName} settings.`);
        }
    }
    applyDescriptorSelection(descriptor, optionValue) {
        const ctx = this.getChangeContext();
        const finalize = () => {
            this.persistSafely(ctx);
            this.syncAllRows();
            this.tui.requestRender();
        };
        try {
            const outcome = descriptor.onSelect(optionValue, ctx);
            if (outcome && typeof outcome.then === "function") {
                return outcome
                    .then(() => {
                    finalize();
                })
                    .catch((error) => {
                    if (!isCancelledError(error)) {
                        ctx.notifyError(error instanceof Error
                            ? error.message
                            : `Failed to update ${descriptor.label}.`);
                    }
                    this.syncAllRows();
                    this.tui.requestRender();
                });
            }
            finalize();
            return undefined;
        }
        catch (error) {
            if (!isCancelledError(error)) {
                ctx.notifyError(error instanceof Error
                    ? error.message
                    : `Failed to update ${descriptor.label}.`);
            }
            this.syncAllRows();
            this.tui.requestRender();
            return undefined;
        }
    }
    handleCycleChange(id, newLabel) {
        this.latestDescriptors = this.getItems();
        const descriptor = this.findDescriptor(id);
        if (descriptor?.kind !== "cycle")
            return;
        const matched = descriptor.options.find((opt) => opt.label === newLabel);
        if (!matched)
            return;
        void this.applyDescriptorSelection(descriptor, matched.value);
    }
    toSettingItem(initial) {
        if (initial.kind === "cycle") {
            return {
                id: initial.id,
                label: initial.label,
                description: initial.description,
                currentValue: initial.currentValue,
                values: initial.options.map((opt) => opt.label),
            };
        }
        return {
            id: initial.id,
            label: initial.label,
            description: initial.description,
            currentValue: initial.currentValue,
            submenu: (_currentValue, done) => {
                this.latestDescriptors = this.getItems();
                const live = (this.findDescriptor(initial.id) ??
                    initial);
                const cached = live.getCachedOptions?.();
                const submenu = new LazySelectSubmenu({
                    tui: this.tui,
                    theme: this.theme,
                    keybindings: this.keybindings,
                    title: live.submenuTitle ?? `${this.title} › ${live.label}`,
                    description: live.submenuDescription ?? live.description,
                    searchable: live.searchable,
                    loadingText: live.loadingText ?? `Connecting to ${this.agentName}...`,
                    signal: this.signal,
                    initialOptions: cached,
                    getCurrentOptionValue: () => {
                        this.latestDescriptors = this.getItems();
                        const refreshed = this.findDescriptor(live.id);
                        return refreshed && refreshed.kind === "select"
                            ? refreshed.currentOptionValue
                            : live.currentOptionValue;
                    },
                    loadOptions: (signal) => live.loadOptions({
                        ensureSession: () => this.getChangeContext(signal).ensureSession(),
                        signal,
                    }),
                    onPick: (value) => {
                        this.latestDescriptors = this.getItems();
                        const refreshed = (this.findDescriptor(live.id) ??
                            live);
                        return this.applyDescriptorSelection(refreshed, value);
                    },
                    onClose: () => {
                        this.activeSubmenu = undefined;
                        done();
                        this.syncAllRows();
                    },
                    onError: (message) => {
                        this.getChangeContext().notifyError(message);
                    },
                });
                submenu.focused = this._focused;
                this.activeSubmenu = submenu;
                return submenu;
            },
        };
    }
    handleMouse(event) {
        const headerRows = this.activeSubmenu ? 1 : this.description ? 4 : 3;
        if (event.y < headerRows)
            return undefined;
        const res = this.settingsList.handleMouse({
            ...event,
            y: event.y - headerRows,
        });
        if (res?.handled) {
            this.tui.requestRender();
        }
        return res;
    }
    handleInput(data) {
        this.settingsList.handleInput(data);
        this.tui.requestRender();
    }
    invalidate() {
        this.topBorder.invalidate();
        this.bottomBorder.invalidate();
        this.settingsList.invalidate();
    }
    render(width) {
        const innerWidth = Math.max(10, width - 2);
        const bodyLines = this.settingsList
            .render(innerWidth)
            .map((line) => ` ${truncateToWidth(line, innerWidth)}`);
        if (this.activeSubmenu) {
            return [
                ...this.topBorder.render(width),
                ...bodyLines,
                ...this.bottomBorder.render(width),
            ];
        }
        const headerLines = [
            ` ${truncateToWidth(this.theme.bold(this.theme.fg("accent", this.title)), innerWidth)}`,
        ];
        if (this.description) {
            headerLines.push(` ${truncateToWidth(this.theme.fg("muted", this.description), innerWidth)}`);
        }
        headerLines.push("");
        return [
            ...this.topBorder.render(width),
            ...headerLines,
            ...bodyLines,
            ...this.bottomBorder.render(width),
        ];
    }
}
function disambiguateLabels(entries, getBaseLabel, getTieBreaker) {
    const counts = new Map();
    const bases = entries.map(getBaseLabel);
    for (const base of bases) {
        counts.set(base, (counts.get(base) ?? 0) + 1);
    }
    return entries.map((entry, idx) => {
        const base = bases[idx] ?? "";
        const label = (counts.get(base) ?? 0) > 1 ? `${base} (${getTieBreaker(entry)})` : base;
        return { label, entry };
    });
}
/**
 * Open the interactive settings panel in TUI mode, or a looping direct-jump
 * `ctx.ui.select` menu in RPC / non-TUI environments. Never spawns a CLI session
 * up front; live submenus connect lazily on demand.
 */
export async function showAgentSettings(ctx, options) {
    if (!ctx.hasUI || options.signal?.aborted)
        return;
    if (ctx.mode === "tui") {
        await ctx.ui.custom((tui, theme, keybindings, done) => {
            let settled = false;
            let panel;
            const finish = () => {
                if (settled)
                    return;
                settled = true;
                options.signal?.removeEventListener("abort", onAbort);
                panel?.dispose();
                done(undefined);
            };
            const onAbort = () => finish();
            options.signal?.addEventListener("abort", onAbort, { once: true });
            panel = new AgentSettingsPanel({
                tui,
                theme,
                keybindings,
                agentName: options.agentName,
                title: options.title,
                description: options.description,
                signal: options.signal,
                getItems: options.getItems,
                getChangeContext: options.getChangeContext,
                persist: options.persist,
                onClose: finish,
            });
            const disposePanel = panel.dispose.bind(panel);
            return Object.assign(panel, {
                dispose() {
                    options.signal?.removeEventListener("abort", onAbort);
                    disposePanel();
                },
            });
        }, {
            blocked: {
                kind: "question",
                message: options.blockedMessage ??
                    `Configuring ${options.agentName} settings`,
            },
        });
        return;
    }
    for (;;) {
        if (options.signal?.aborted)
            return;
        const items = options.getItems();
        if (items.length === 0)
            return;
        const rows = disambiguateLabels(items, (item) => `${item.label}: ${item.currentValue}`, (item) => item.id);
        const pickedRowLabel = await ctx.ui.select(options.title, rows.map((row) => row.label), { signal: options.signal, blockedKind: "question" });
        if (!pickedRowLabel)
            return;
        const pickedItem = rows.find((row) => row.label === pickedRowLabel)?.entry;
        if (!pickedItem)
            return;
        const changeCtx = options.getChangeContext(options.signal);
        const persistSafely = () => {
            try {
                options.persist();
            }
            catch (error) {
                changeCtx.notifyError(error instanceof Error
                    ? error.message
                    : `Failed to save ${options.agentName} settings.`);
            }
        };
        if (pickedItem.kind === "cycle") {
            if (pickedItem.options.length === 0)
                continue;
            const currentIdx = pickedItem.options.findIndex((opt) => opt.label === pickedItem.currentValue);
            const nextOpt = pickedItem.options[(currentIdx + 1) % pickedItem.options.length];
            if (!nextOpt)
                continue;
            try {
                await pickedItem.onSelect(nextOpt.value, changeCtx);
                persistSafely();
            }
            catch (error) {
                if (!isCancelledError(error)) {
                    changeCtx.notifyError(error instanceof Error
                        ? error.message
                        : `Failed to update ${pickedItem.label}.`);
                }
            }
            continue;
        }
        let submenuOptions;
        try {
            submenuOptions =
                pickedItem.getCachedOptions?.() ??
                    (await pickedItem.loadOptions({
                        ensureSession: () => changeCtx.ensureSession(),
                        signal: options.signal,
                    }));
        }
        catch (error) {
            if (!options.signal?.aborted && !isCancelledError(error)) {
                changeCtx.notifyError(error instanceof Error
                    ? error.message
                    : `Failed to load ${pickedItem.label} options.`);
            }
            continue;
        }
        if (options.signal?.aborted)
            return;
        if (submenuOptions.length === 0)
            continue;
        const liveItem = options
            .getItems()
            .find((item) => item.id === pickedItem.id);
        if (liveItem?.kind !== "select")
            continue;
        const optionEntries = disambiguateLabels(submenuOptions, (opt) => {
            const prefix = opt.value === liveItem.currentOptionValue ? "✓ " : "";
            return opt.description
                ? `${prefix}${opt.label} — ${opt.description}`
                : `${prefix}${opt.label}`;
        }, (opt) => opt.value);
        const pickedOptLabel = await ctx.ui.select(pickedItem.submenuTitle ?? `${options.title} › ${pickedItem.label}`, optionEntries.map((entry) => entry.label), { signal: options.signal, blockedKind: "question" });
        if (!pickedOptLabel)
            continue;
        const matchedOpt = optionEntries.find((entry) => entry.label === pickedOptLabel)?.entry;
        if (!matchedOpt)
            continue;
        try {
            await liveItem.onSelect(matchedOpt.value, options.getChangeContext(options.signal));
            persistSafely();
        }
        catch (error) {
            if (!isCancelledError(error)) {
                changeCtx.notifyError(error instanceof Error
                    ? error.message
                    : `Failed to update ${pickedItem.label}.`);
            }
        }
    }
}
