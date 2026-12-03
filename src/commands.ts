import {
  DynamicBorder,
  type KeybindingsManager,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import {
  type AutocompleteItem,
  type Component,
  type Focusable,
  fuzzyFilter,
  Input,
  type SelectItem,
  SelectList,
  type SelectListTheme,
  type TUI,
  truncateToWidth,
} from "@earendil-works/pi-tui";
import { sanitizeExcerpt } from "./transport.ts";
import type {
  AgentCommand,
  AgentCommandGroup,
  AgentCommandPrefix,
  AgentSession,
  DelegationContext,
  ResolvedAgentCommand,
} from "./types.ts";

const PICKER_MAX_VISIBLE = 10;
const INLINE_COMMAND_RE = /^([/$])([^\s/]+)(?:\s+([\s\S]*))?$/;

/**
 * Upstream CLI commands owned by Pi (or incompatible with headless delegation)
 * excluded from discovered commands by default. Built-in commands are never filtered.
 */
export const DEFAULT_DENYLISTED_COMMANDS: ReadonlySet<string> = new Set([
  "exit",
  "quit",
  "help",
  "clear",
  "new",
  "resume",
  "status",
  "login",
  "logout",
  "model",
  "settings",
  "config",
]);

/** Housekeeping commands that omit `<pi_conversation>` context by default. */
export const DEFAULT_SKIP_CONTEXT_COMMANDS: ReadonlySet<string> = new Set([
  "compact",
]);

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

function normalizeBareName(value: string): string {
  return value
    .trim()
    .replace(/^[/$]+/, "")
    .toLowerCase();
}

/** Normalize one `AgentCommand` into its canonical resolved shape, or undefined if invalid. */
export function normalizeAgentCommand<
  TSession extends AgentSession = AgentSession,
  TState = unknown,
>(
  command: AgentCommand<TSession, TState>,
  forcedGroup?: AgentCommandGroup,
): ResolvedAgentCommand<TSession, TState> | undefined {
  const rawName = command.name.trim();
  if (!rawName) return undefined;

  let prefix: AgentCommandPrefix;
  let bareName: string;
  if (rawName.startsWith("/") || rawName.startsWith("$")) {
    prefix = command.prefix ?? (rawName[0] as AgentCommandPrefix);
    bareName = rawName.slice(1).trim();
  } else {
    prefix = command.prefix ?? "/";
    bareName = rawName;
  }

  if (!bareName || /\s/.test(bareName) || bareName.includes("/")) {
    return undefined;
  }

  const description = command.description
    ? sanitizeExcerpt(command.description, 160) || undefined
    : undefined;
  const argumentHint = command.argumentHint
    ? sanitizeExcerpt(command.argumentHint, 80) || undefined
    : undefined;
  const group: AgentCommandGroup = forcedGroup ?? command.group ?? "discovered";
  const input = command.input ?? (argumentHint ? "required" : "optional");
  const skipContext =
    command.skipContext ??
    DEFAULT_SKIP_CONTEXT_COMMANDS.has(bareName.toLowerCase());

  return {
    ...command,
    name: bareName,
    prefix,
    token: `${prefix}${bareName}`,
    description,
    argumentHint,
    group,
    input,
    skipContext,
  };
}

/**
 * Normalize, denylist-filter (discovered only), deduplicate (built-ins win),
 * and order commands (`builtin` first, then `discovered`).
 */
export function filterAgentCommands<
  TSession extends AgentSession = AgentSession,
  TState = unknown,
>(
  commands: readonly AgentCommand<TSession, TState>[],
  options: FilterAgentCommandsOptions = {},
): ResolvedAgentCommand<TSession, TState>[] {
  const denied = new Set<string>();
  const baseDeny = options.denylist ?? DEFAULT_DENYLISTED_COMMANDS;
  for (const entry of baseDeny) {
    const normalized = normalizeBareName(entry);
    if (normalized) denied.add(normalized);
  }
  for (const entry of options.extraDenylist ?? []) {
    const normalized = normalizeBareName(entry);
    if (normalized) denied.add(normalized);
  }

  const normalizedBuiltins: ResolvedAgentCommand<TSession, TState>[] = [];
  const normalizedDiscovered: ResolvedAgentCommand<TSession, TState>[] = [];

  for (const raw of commands) {
    const resolved = normalizeAgentCommand(raw);
    if (!resolved) continue;
    if (resolved.group === "builtin") {
      normalizedBuiltins.push(resolved);
    } else {
      normalizedDiscovered.push(resolved);
    }
  }

  const seen = new Set<string>();
  const result: ResolvedAgentCommand<TSession, TState>[] = [];

  for (const cmd of normalizedBuiltins) {
    const key = `${cmd.prefix}${cmd.name.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cmd);
  }

  for (const cmd of normalizedDiscovered) {
    if (denied.has(cmd.name.toLowerCase())) continue;
    const key = `${cmd.prefix}${cmd.name.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cmd);
  }

  return result;
}

/**
 * Parse a leading single-segment `/cmd` or `$skill` invocation from raw slash
 * arguments. Rejects paths with interior slashes such as `/etc/hosts`.
 */
export function parseInlineCommand(
  rawArgs: string,
): ParsedInlineCommand | undefined {
  const trimmed = rawArgs.trim();
  if (!trimmed) return undefined;
  const match = INLINE_COMMAND_RE.exec(trimmed);
  if (!match) return undefined;
  const prefix = match[1] as AgentCommandPrefix;
  const name = match[2];
  const args = (match[3] ?? "").trim();
  return {
    prefix,
    name,
    token: `${prefix}${name}`,
    args,
  };
}

/** True when `task` begins with a slash command that skips shared context by default (e.g. `/compact`). */
export function shouldSkipContextForTask(
  task: string,
  skipNames: ReadonlySet<string> = DEFAULT_SKIP_CONTEXT_COMMANDS,
): boolean {
  const parsed = parseInlineCommand(task);
  return (
    parsed !== undefined &&
    parsed.prefix === "/" &&
    skipNames.has(parsed.name.toLowerCase())
  );
}

function formatCommandPrimaryLabel(
  command: Pick<ResolvedAgentCommand, "token" | "label" | "argumentHint">,
): string {
  if (command.label) return command.label;
  return command.argumentHint
    ? `${command.token} ${command.argumentHint}`
    : command.token;
}

/**
 * Build Pi argument autocomplete items for `/<agent> /...` or `/<agent> $...`.
 * Only triggers while completing the first token (no whitespace yet).
 */
export function buildCommandCompletions<
  TSession extends AgentSession = AgentSession,
  TState = unknown,
>(
  commands: readonly ResolvedAgentCommand<TSession, TState>[],
  argumentPrefix: string,
): AutocompleteItem[] | null {
  if (!argumentPrefix || /\s/.test(argumentPrefix)) return null;
  const prefix = argumentPrefix[0];
  if (prefix !== "/" && prefix !== "$") return null;

  const matchingPrefix = commands.filter((cmd) => cmd.prefix === prefix);
  if (matchingPrefix.length === 0) return null;

  const query = argumentPrefix.slice(1);
  const filtered =
    query.length === 0
      ? matchingPrefix
      : fuzzyFilter(
          matchingPrefix,
          query,
          (cmd) => `${cmd.name} ${cmd.description ?? ""}`,
        );
  if (filtered.length === 0) return null;

  return filtered.map((cmd) => ({
    value:
      cmd.input === "required" || cmd.input === "optional"
        ? `${cmd.token} `
        : cmd.token,
    label: formatCommandPrimaryLabel(cmd),
    ...(cmd.description ? { description: cmd.description } : {}),
  }));
}

export type CommandPickerPanelOptions<
  TSession extends AgentSession = AgentSession,
  TState = unknown,
> = {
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
export class CommandPickerPanel<
  TSession extends AgentSession = AgentSession,
  TState = unknown,
> implements Component, Focusable
{
  private readonly tui: TUI;
  private readonly theme: Theme;
  private readonly keybindings: KeybindingsManager;
  private readonly title: string;
  private readonly allCommands: readonly ResolvedAgentCommand<
    TSession,
    TState
  >[];
  private readonly maxVisible: number;
  private readonly onSelect: (
    command: ResolvedAgentCommand<TSession, TState>,
  ) => void;
  private readonly onCancel: () => void;
  private readonly topBorder: DynamicBorder;
  private readonly bottomBorder: DynamicBorder;
  private readonly input: Input;
  private readonly selectTheme: SelectListTheme;

  private _focused = false;
  private filteredCommands: readonly ResolvedAgentCommand<TSession, TState>[];
  private selectList: SelectList;
  private selectedIndex = 0;

  constructor(options: CommandPickerPanelOptions<TSession, TState>) {
    this.tui = options.tui;
    this.theme = options.theme;
    this.keybindings = options.keybindings;
    this.title = options.title;
    this.allCommands = options.commands;
    this.maxVisible = options.maxVisible ?? PICKER_MAX_VISIBLE;
    this.onSelect = options.onSelect;
    this.onCancel = options.onCancel;

    const borderColor = (s: string) => options.theme.fg("accent", s);
    this.topBorder = new DynamicBorder(borderColor);
    this.bottomBorder = new DynamicBorder(borderColor);
    this.input = new Input({
      prompt: options.theme.fg("accent", "› "),
      placeholder: "Type to filter commands...",
      placeholderStyle: (text) => options.theme.fg("dim", text),
    });
    this.selectTheme = {
      selectedPrefix: (text) => options.theme.fg("accent", text),
      selectedText: (text) =>
        options.theme.bold(options.theme.fg("accent", text)),
      description: (text) => options.theme.fg("muted", text),
      scrollInfo: (text) => options.theme.fg("dim", text),
      noMatch: (text) => options.theme.fg("dim", text),
    };
    this.filteredCommands = options.commands;
    this.selectList = this.buildSelectList(this.filteredCommands);
  }

  get focused(): boolean {
    return this._focused;
  }

  set focused(value: boolean) {
    this._focused = value;
    this.input.focused = value;
  }

  private buildSelectList(
    commands: readonly ResolvedAgentCommand<TSession, TState>[],
  ): SelectList {
    const items: SelectItem[] = commands.map((cmd) => ({
      value: cmd.token,
      label: formatCommandPrimaryLabel(cmd),
      description: cmd.description,
    }));
    return new SelectList(items, this.maxVisible, this.selectTheme, {
      minPrimaryColumnWidth: 16,
      maxPrimaryColumnWidth: 36,
    });
  }

  private applyFilter(): void {
    const query = this.input.getValue().trim();
    this.filteredCommands =
      query.length === 0
        ? this.allCommands
        : fuzzyFilter(
            [...this.allCommands],
            query,
            (cmd) =>
              `${cmd.token} ${cmd.argumentHint ?? ""} ${cmd.description ?? ""}`,
          );
    this.selectedIndex = 0;
    this.selectList = this.buildSelectList(this.filteredCommands);
  }

  private moveSelection(nextIndex: number): void {
    const count = this.filteredCommands.length;
    if (count === 0) return;
    const clamped = Math.max(0, Math.min(count - 1, nextIndex));
    this.selectedIndex = clamped;
    this.selectList.setSelectedIndex(clamped);
    this.tui.requestRender();
  }

  handleInput(data: string): void {
    if (this.keybindings.matches(data, "tui.select.cancel")) {
      this.onCancel();
      return;
    }

    if (
      this.keybindings.matches(data, "tui.select.confirm") ||
      data === "\r" ||
      data === "\n"
    ) {
      const selected = this.filteredCommands[this.selectedIndex];
      if (selected) {
        this.onSelect(selected);
      }
      return;
    }

    const count = this.filteredCommands.length;
    if (this.keybindings.matches(data, "tui.select.up")) {
      if (count > 0) {
        this.moveSelection(
          this.selectedIndex === 0 ? count - 1 : this.selectedIndex - 1,
        );
      }
      return;
    }
    if (this.keybindings.matches(data, "tui.select.down")) {
      if (count > 0) {
        this.moveSelection(
          this.selectedIndex === count - 1 ? 0 : this.selectedIndex + 1,
        );
      }
      return;
    }
    if (this.keybindings.matches(data, "tui.select.pageUp")) {
      if (count > 0) {
        this.moveSelection(this.selectedIndex - this.maxVisible);
      }
      return;
    }
    if (this.keybindings.matches(data, "tui.select.pageDown")) {
      if (count > 0) {
        this.moveSelection(this.selectedIndex + this.maxVisible);
      }
      return;
    }

    const prevValue = this.input.getValue();
    this.input.handleInput(data);
    if (this.input.getValue() !== prevValue) {
      this.applyFilter();
    }
    this.tui.requestRender();
  }

  invalidate(): void {
    this.topBorder.invalidate();
    this.bottomBorder.invalidate();
    this.input.invalidate();
    this.selectList.invalidate();
  }

  render(width: number): string[] {
    const innerWidth = Math.max(10, width - 2);
    const inputLines = this.input
      .render(innerWidth)
      .map((line) => ` ${truncateToWidth(line, innerWidth)}`);
    const listLines = this.selectList
      .render(innerWidth)
      .map((line) => ` ${truncateToWidth(line, innerWidth)}`);

    return [
      ...this.topBorder.render(width),
      ` ${truncateToWidth(this.theme.bold(this.theme.fg("accent", this.title)), innerWidth)}`,
      ...inputLines,
      "",
      ...listLines,
      "",
      ` ${truncateToWidth(this.theme.fg("dim", "↑↓ navigate · enter select · esc back"), innerWidth)}`,
      ...this.bottomBorder.render(width),
    ];
  }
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
export async function showCommandPicker<
  TSession extends AgentSession = AgentSession,
  TState = unknown,
>(
  ctx: DelegationContext,
  commands: readonly ResolvedAgentCommand<TSession, TState>[],
  options: ShowCommandPickerOptions,
): Promise<ResolvedAgentCommand<TSession, TState> | undefined> {
  if (commands.length === 0 || !ctx.hasUI || options.signal?.aborted) {
    return undefined;
  }

  const title = options.title ?? `${options.agentName} commands`;

  if (ctx.mode === "tui") {
    return ctx.ui.custom<ResolvedAgentCommand<TSession, TState> | undefined>(
      (tui, theme, keybindings, done) => {
        let settled = false;
        const finish = (
          choice: ResolvedAgentCommand<TSession, TState> | undefined,
        ) => {
          if (settled) return;
          settled = true;
          options.signal?.removeEventListener("abort", onAbort);
          done(choice);
        };
        const onAbort = () => finish(undefined);
        options.signal?.addEventListener("abort", onAbort, { once: true });

        const panel = new CommandPickerPanel({
          tui,
          theme,
          keybindings,
          title,
          commands,
          onSelect: finish,
          onCancel: () => finish(undefined),
        });
        return Object.assign(panel, {
          dispose() {
            options.signal?.removeEventListener("abort", onAbort);
          },
        });
      },
      {
        blocked: {
          kind: "question",
          message:
            options.blockedMessage ?? `Selecting ${options.agentName} command`,
        },
      },
    );
  }

  const counts = new Map<string, number>();
  const rawLabels = commands.map((cmd) => {
    const primary = formatCommandPrimaryLabel(cmd);
    return cmd.description ? `${primary} — ${cmd.description}` : primary;
  });
  for (const label of rawLabels) {
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const entries = commands.map((cmd, index) => {
    const base = rawLabels[index];
    const label = (counts.get(base) ?? 0) > 1 ? `${base} (${cmd.token})` : base;
    return { label, command: cmd };
  });

  const picked = await ctx.ui.select(
    title,
    entries.map((entry) => entry.label),
    { signal: options.signal, blockedKind: "question" },
  );
  if (!picked) return undefined;
  return entries.find((entry) => entry.label === picked)?.command;
}
