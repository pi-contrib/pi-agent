import { DynamicBorder, getMarkdownTheme, truncateToVisualLines, } from "@earendil-works/pi-coding-agent";
import { Box, Container, Markdown, Spacer, Text, truncateToWidth, } from "@earendil-works/pi-tui";
import { askQuestions, defineQuestions, } from "@pi-contrib/pi-tui";
import { formatContextLine, formatPlanFilesLine } from "./context.js";
const TOOL_PREVIEW_LINES = 15;
const LIVE_PREVIEW_LINES = 6;
const LIVE_ACTIVITY_LINES = 4;
const LIVE_PLAN_LINES = 5;
const EXPANDED_DIFF_MAX_LINES = 80;
export function formatDuration(ms) {
    const seconds = ms / 1000;
    if (seconds < 60)
        return `${seconds.toFixed(1)}s`;
    const totalSeconds = Math.floor(seconds);
    const minutes = Math.floor(totalSeconds / 60);
    const remainder = totalSeconds % 60;
    if (minutes < 60)
        return `${minutes}m ${remainder}s`;
    return `${Math.floor(minutes / 60)}h ${minutes % 60}m ${remainder}s`;
}
export function formatCompactLine(text, maxLength = 100) {
    const oneLine = text.replace(/\s+/g, " ").trim();
    return oneLine.length > maxLength
        ? `${oneLine.slice(0, Math.max(0, maxLength - 3))}...`
        : oneLine;
}
export function formatModelBadge(model, effort) {
    if (!model)
        return effort ? `(${effort})` : undefined;
    return effort ? `${model} (${effort})` : model;
}
export function formatAgentBadge(agent) {
    return agent ? `@${agent}` : undefined;
}
export function formatTokenCount(tokenUsage) {
    const total = tokenUsage?.totalTokens;
    if (typeof total !== "number" || total <= 0)
        return undefined;
    if (total >= 1_000_000)
        return `${(total / 1_000_000).toFixed(1)}M tok`;
    if (total >= 1_000)
        return `${(total / 1_000).toFixed(1)}k tok`;
    return `${total} tok`;
}
export function formatCostUsd(costUsd) {
    if (typeof costUsd !== "number" || !(costUsd > 0))
        return undefined;
    return `$${costUsd < 1 ? costUsd.toFixed(4) : costUsd.toFixed(2)}`;
}
export function formatDiffBadge(diff) {
    if (!diff || (diff.added === 0 && diff.removed === 0))
        return undefined;
    return `+${diff.added} -${diff.removed}`;
}
export function formatPlanStepLine(step) {
    const glyph = step.status === "completed"
        ? "✓"
        : step.status === "inProgress"
            ? "▸"
            : "○";
    return `${glyph} ${step.step}`;
}
function planColor(step) {
    return step.status === "completed"
        ? "success"
        : step.status === "inProgress"
            ? "accent"
            : "dim";
}
export function formatBoundedDiffMarkdown(diffText, maxLines = EXPANDED_DIFF_MAX_LINES) {
    const lines = diffText.replace(/\r/g, "").split("\n");
    if (lines.length <= maxLines) {
        return `\`\`\`diff\n${lines.join("\n")}\n\`\`\``;
    }
    const hidden = lines.length - maxLines;
    return `\`\`\`diff\n${lines.slice(0, maxLines).join("\n")}\n\`\`\`\n_… ${hidden} more diff lines_`;
}
/**
 * Lines for the "▸ task" row of the live panel and result card. A follow-up
 * built from question answers renders as a numbered list from structured
 * metadata; other tasks stay a single line.
 */
export function formatTaskLines(task, questionAnswers, options = {}) {
    const { maxLength, maxItems } = options;
    const compact = (text) => maxLength === undefined ? text : formatCompactLine(text, maxLength);
    if (!questionAnswers || questionAnswers.answers.length === 0) {
        return [`▸ ${compact(task)}`];
    }
    const shown = maxItems === undefined
        ? questionAnswers.answers
        : questionAnswers.answers.slice(0, maxItems);
    const lines = [
        "▸ Your answers",
        ...shown.map(({ question: prompt, answer }, index) => `  ${compact(`${index + 1}. ${prompt} → ${answer}`)}`),
    ];
    const hidden = questionAnswers.answers.length - shown.length;
    if (hidden > 0)
        lines.push(`  … ${hidden} more`);
    if (questionAnswers.finished) {
        lines.push(`  ${compact("(Finished questions early)")}`);
    }
    return lines;
}
export function delegationHeader(status, failed) {
    if (failed || status === "failed") {
        return { icon: "✗", label: "Failed", color: "error" };
    }
    if (status === "refusal") {
        return { icon: "✗", label: "Refused", color: "error" };
    }
    if (status === "interrupted" || status === "cancelled") {
        return { icon: "✗", label: "Cancelled", color: "error" };
    }
    if (status === "max_tokens" || status === "max_turn_requests") {
        return { icon: "◆", label: "Truncated", color: "warning" };
    }
    if (status === "completed" || status === "end_turn") {
        return { icon: "✓", label: "Completed", color: "success" };
    }
    return { icon: "◆", label: "Finished", color: "warning" };
}
function isNormalCompletionStatus(status) {
    return status === "completed" || status === "end_turn";
}
function resolveModeBadge(details) {
    if (details.modeBadge)
        return details.modeBadge;
    if (details.mode === "readOnly")
        return "[read-only]";
    if (details.mode === "plan")
        return "[plan]";
    if (details.mode === "acceptEdits")
        return "[accept-edits]";
    if (details.readOnly)
        return "[read-only]";
    return undefined;
}
function buildSummaryHeaderParts(params) {
    const header = delegationHeader(params.status, params.failed);
    const parts = [
        {
            text: `${header.icon} ${params.title ?? header.label}`,
            color: header.color,
        },
    ];
    const modelBadge = formatModelBadge(params.model, params.effort);
    if (modelBadge)
        parts.push({ text: modelBadge, color: "text" });
    const agentBadge = formatAgentBadge(params.agent);
    if (agentBadge)
        parts.push({ text: agentBadge, color: "accent" });
    const modeBadge = resolveModeBadge(params);
    if (modeBadge)
        parts.push({ text: modeBadge, color: "muted" });
    const diffBadge = formatDiffBadge(params.diff);
    if (diffBadge)
        parts.push({ text: diffBadge, color: "muted" });
    if (params.hasContext)
        parts.push({ text: "+ctx", color: "muted" });
    const tokenBadge = formatTokenCount(params.tokenUsage);
    if (tokenBadge)
        parts.push({ text: tokenBadge, color: "dim" });
    if (params.durationLabel) {
        parts.push({ text: params.durationLabel, color: "dim" });
    }
    if (params.status &&
        !isNormalCompletionStatus(params.status) &&
        !params.failed) {
        parts.push({
            text: params.formatStatus
                ? params.formatStatus(params.status)
                : params.status,
            color: header.color,
        });
    }
    if (params.stepCount && params.stepCount > 0) {
        parts.push({
            text: params.stepCount === 1 ? "1 step" : `${params.stepCount} steps`,
            color: "muted",
        });
    }
    return parts;
}
function joinStyledParts(parts, theme) {
    return parts
        .map((part) => theme.fg(part.color, part.text))
        .join(theme.fg("dim", " · "));
}
/** Width-cached Markdown preview component truncated to `maxVisualLines`. */
export class MarkdownPreviewComponent {
    markdown;
    maxVisualLines;
    formatHint;
    cachedWidth;
    cachedLines;
    constructor(text, theme, maxVisualLines, formatHint) {
        this.markdown = new Markdown(text, 0, 0, getMarkdownTheme(), {
            color: (value) => theme.fg("toolOutput", value),
        });
        this.maxVisualLines = maxVisualLines;
        this.formatHint = formatHint;
    }
    invalidate() {
        this.cachedWidth = undefined;
        this.cachedLines = undefined;
        this.markdown.invalidate();
    }
    render(width) {
        if (this.cachedWidth === width && this.cachedLines) {
            return this.cachedLines;
        }
        const rendered = this.markdown.render(width);
        if (rendered.length <= this.maxVisualLines) {
            this.cachedWidth = width;
            this.cachedLines = [...rendered];
            return this.cachedLines;
        }
        const hidden = rendered.length - this.maxVisualLines;
        this.cachedWidth = width;
        this.cachedLines = [
            ...rendered.slice(0, this.maxVisualLines),
            truncateToWidth(this.formatHint(hidden), width),
        ];
        return this.cachedLines;
    }
}
/** Unified live streaming delegation panel for `/cmd` runs in TUI mode. */
export class AgentLivePanel {
    static SPINNER = ["⣾", "⣽", "⣻", "⢿", "⡿", "⣟", "⣯", "⣷"];
    tui;
    theme;
    keybindings;
    agentName;
    task;
    questionAnswers;
    onCancel;
    onSteer;
    startedAt = Date.now();
    timer;
    topBorder;
    bottomBorder;
    frame = 0;
    expanded = false;
    activity;
    constructor(options) {
        this.tui = options.tui;
        this.theme = options.theme;
        this.keybindings = options.keybindings;
        this.agentName = options.agentName;
        this.task = options.task;
        this.questionAnswers = options.questionAnswers;
        this.onCancel = options.onCancel;
        this.onSteer = options.onSteer;
        this.activity = {
            phase: "starting",
            text: options.initial?.startingText ?? `Starting ${options.agentName}`,
            model: options.initial?.model,
            effort: options.initial?.effort,
            agent: options.initial?.agent,
            modeBadge: options.initial?.modeBadge,
            readOnly: options.initial?.readOnly,
            activities: [],
            plan: [],
            steerable: false,
        };
        const borderColor = (s) => options.theme.fg("accent", s);
        this.topBorder = new DynamicBorder(borderColor);
        this.bottomBorder = new DynamicBorder(borderColor);
        this.timer = setInterval(() => {
            this.frame += 1;
            this.tui.requestRender();
        }, 120);
        this.timer.unref();
    }
    update(activity) {
        this.activity = {
            ...activity,
            model: activity.model ?? this.activity.model,
            effort: activity.effort ?? this.activity.effort,
            agent: activity.agent ?? this.activity.agent,
            modeBadge: activity.modeBadge ?? this.activity.modeBadge,
            readOnly: activity.readOnly ?? this.activity.readOnly,
        };
        this.tui.requestRender();
    }
    handleInput(data) {
        if (this.keybindings.matches(data, "tui.select.cancel")) {
            this.onCancel();
            return;
        }
        if (this.keybindings.matches(data, "app.tools.expand")) {
            this.expanded = !this.expanded;
            this.tui.requestRender();
            return;
        }
        if ((data === "\r" || data === "\n") &&
            this.activity.steerable &&
            this.onSteer) {
            this.onSteer();
        }
    }
    invalidate() {
        this.topBorder.invalidate();
        this.bottomBorder.invalidate();
    }
    dispose() {
        clearInterval(this.timer);
    }
    render(width) {
        const innerWidth = Math.max(10, width - 2);
        const elapsed = formatDuration(Date.now() - this.startedAt);
        const isPermission = this.activity.phase === "permission";
        const isQuestion = this.activity.phase === "question";
        const isCancelling = this.activity.phase === "cancelling";
        const glyph = isPermission || isQuestion
            ? this.theme.fg("warning", "⚠")
            : this.theme.fg(isCancelling ? "dim" : "accent", AgentLivePanel.SPINNER[this.frame % AgentLivePanel.SPINNER.length]);
        const headerParts = [
            `${glyph} ${this.theme.bold(this.theme.fg("accent", this.agentName))}`,
        ];
        const modelBadge = formatModelBadge(this.activity.model, this.activity.effort);
        if (modelBadge)
            headerParts.push(this.theme.fg("text", modelBadge));
        const agentBadge = formatAgentBadge(this.activity.agent);
        if (agentBadge)
            headerParts.push(this.theme.fg("accent", agentBadge));
        const modeBadge = resolveModeBadge(this.activity);
        if (modeBadge)
            headerParts.push(this.theme.fg("muted", modeBadge));
        const phaseLabel = isPermission
            ? this.theme.fg("warning", `Waiting for approval: ${this.activity.text}`)
            : isQuestion
                ? this.theme.fg("warning", this.activity.text)
                : isCancelling
                    ? this.theme.fg("dim", "Cancelling...")
                    : this.theme.fg("muted", this.activity.text);
        headerParts.push(phaseLabel);
        headerParts.push(this.theme.fg("dim", elapsed));
        const lines = [
            ...this.topBorder.render(width),
            ` ${truncateToWidth(headerParts.join(this.theme.fg("dim", " · ")), innerWidth)}`,
            ...formatTaskLines(this.task, this.questionAnswers, {
                maxLength: innerWidth,
                maxItems: LIVE_ACTIVITY_LINES,
            }).map((line) => ` ${truncateToWidth(this.theme.fg("dim", line), innerWidth)}`),
        ];
        const plan = this.activity.plan ?? [];
        if (plan.length > 0) {
            lines.push("");
            const planSteps = this.expanded ? plan : plan.slice(0, LIVE_PLAN_LINES);
            for (const planStep of planSteps) {
                lines.push(` ${truncateToWidth(this.theme.fg(planColor(planStep), formatPlanStepLine(planStep)), innerWidth)}`);
            }
            if (!this.expanded && plan.length > LIVE_PLAN_LINES) {
                lines.push(` ${truncateToWidth(this.theme.fg("dim", `… ${plan.length - LIVE_PLAN_LINES} more`), innerWidth)}`);
            }
        }
        const recentSteps = this.expanded
            ? this.activity.activities
            : this.activity.activities.slice(-LIVE_ACTIVITY_LINES);
        if (recentSteps.length > 0) {
            lines.push("");
            for (const step of recentSteps) {
                lines.push(` ${truncateToWidth(this.theme.fg("muted", step), innerWidth)}`);
            }
        }
        const preview = this.activity.preview?.trim();
        if (preview) {
            lines.push("");
            const { visualLines } = truncateToVisualLines(preview, LIVE_PREVIEW_LINES, innerWidth, 0, "end");
            for (const line of visualLines) {
                lines.push(` ${truncateToWidth(this.theme.fg("toolOutput", line), innerWidth)}`);
            }
        }
        const stepsHint = this.expanded
            ? "ctrl+o to collapse steps"
            : "ctrl+o to expand steps";
        const footerHint = this.activity.steerable && this.onSteer
            ? `enter to steer · ${stepsHint} · esc to cancel`
            : `${stepsHint} · esc to cancel`;
        lines.push("");
        lines.push(` ${truncateToWidth(this.theme.fg("dim", footerHint), innerWidth)}`);
        lines.push(...this.bottomBorder.render(width));
        return lines;
    }
}
function appendExpandedDetails(container, details, theme) {
    if (details.plan && details.plan.length > 0) {
        container.addChild(new Spacer(1));
        for (const planStep of details.plan) {
            container.addChild(new Text(theme.fg(planColor(planStep), formatPlanStepLine(planStep)), 0, 0));
        }
    }
    if (details.activities.length > 0) {
        container.addChild(new Spacer(1));
        for (const activity of details.activities) {
            container.addChild(new Text(theme.fg("muted", activity), 0, 0));
        }
    }
    const cost = formatCostUsd(details.costUsd);
    const footer = [
        formatContextLine(details),
        cost ? `Estimated API cost: ${cost}` : undefined,
    ].filter((line) => Boolean(line));
    if (footer.length > 0) {
        container.addChild(new Spacer(1));
        for (const line of footer) {
            container.addChild(new Text(theme.fg("dim", line), 0, 0));
        }
    }
    if (details.diff?.diff) {
        container.addChild(new Spacer(1));
        const lines = details.diff.diff.replace(/\r/g, "").split("\n");
        const visible = lines.slice(0, EXPANDED_DIFF_MAX_LINES);
        for (const line of visible) {
            const color = line.startsWith("diff --git") || line.startsWith("@@")
                ? "accent"
                : line.startsWith("+") && !line.startsWith("+++")
                    ? "success"
                    : line.startsWith("-") && !line.startsWith("---")
                        ? "error"
                        : "dim";
            container.addChild(new Text(theme.fg(color, line), 0, 0));
        }
        if (lines.length > EXPANDED_DIFF_MAX_LINES) {
            container.addChild(new Text(theme.fg("muted", `… ${lines.length - EXPANDED_DIFF_MAX_LINES} more diff lines`), 0, 0));
        }
    }
}
export function renderMessageCard(details, options) {
    const { agentName, expanded, outputPad, expandHint, theme, formatStatus } = options;
    const status = details.status ?? details.stopReason;
    const failed = status === "failed" || status === "refusal";
    const headerParts = buildSummaryHeaderParts({
        title: agentName,
        status,
        failed,
        model: details.model,
        effort: details.effort,
        agent: details.agent,
        mode: details.mode,
        modeBadge: details.modeBadge,
        readOnly: details.readOnly,
        diff: details.diff,
        hasContext: Boolean(details.contextMessages),
        tokenUsage: details.tokenUsage,
        durationLabel: details.durationMs !== undefined
            ? formatDuration(details.durationMs)
            : undefined,
        formatStatus,
    });
    const box = new Box(outputPad, 1, (line) => theme.bg("customMessageBg", line));
    box.addChild(new Text(joinStyledParts(headerParts, theme), 0, 0));
    const taskLines = formatTaskLines(details.task, details.questionAnswers, expanded ? {} : { maxLength: 110 });
    box.addChild(new Text(theme.fg("dim", taskLines.join("\n")), 0, 0));
    const planLine = formatPlanFilesLine(details.planFiles, "Plan", "Plans");
    if (planLine) {
        box.addChild(new Text(theme.fg("accent", planLine), 0, 0));
    }
    const hasExpandableDetails = details.activities.length > 0 ||
        (details.plan?.length ?? 0) > 0 ||
        Boolean(details.diff?.diff) ||
        formatCostUsd(details.costUsd) !== undefined ||
        Boolean(details.contextMessages);
    if (hasExpandableDetails) {
        if (expanded) {
            appendExpandedDetails(box, details, theme);
        }
        else {
            const count = details.activities.length;
            const summaryParts = [];
            if (count > 0) {
                summaryParts.push(count === 1 ? "1 step" : `${count} steps`);
            }
            if (details.diff?.files.length) {
                const fc = details.diff.files.length;
                summaryParts.push(fc === 1 ? "1 file diff" : `${fc} file diffs`);
            }
            const label = summaryParts.length > 0 ? summaryParts.join(", ") : "details";
            box.addChild(new Text(theme.fg("muted", `● ${label} (${expandHint})`), 0, 0));
        }
    }
    box.addChild(new Spacer(1));
    box.addChild(new Markdown(details.responseText, 0, 0, getMarkdownTheme(), {
        color: (value) => theme.fg("toolOutput", value),
    }));
    return box;
}
/**
 * Leak-safe live timer for streaming tool results. Each render resets
 * `missedTicks`; if ticks stop triggering renders (unmounted/abandoned call),
 * the interval self-clears automatically.
 */
export function getToolTimerText(state, isPartial, isError, durationMs, invalidate) {
    state.missedTicks = 0;
    if (state.startedAt !== undefined && isPartial && !state.interval) {
        state.interval = setInterval(() => {
            state.missedTicks = (state.missedTicks ?? 0) + 1;
            if (state.missedTicks > 2) {
                clearInterval(state.interval);
                state.interval = undefined;
                return;
            }
            invalidate();
        }, 1_000);
        state.interval.unref();
    }
    if (!isPartial || isError) {
        state.endedAt ??= Date.now();
        if (state.interval) {
            clearInterval(state.interval);
            state.interval = undefined;
        }
    }
    if (!isPartial && durationMs !== undefined) {
        return `Took ${formatDuration(durationMs)}`;
    }
    if (state.startedAt === undefined)
        return undefined;
    const end = state.endedAt ?? Date.now();
    return `${isPartial ? "Elapsed" : "Took"} ${formatDuration(end - state.startedAt)}`;
}
export function renderToolCall(toolName, args, theme, context, formatCallBadges) {
    if (context.executionStarted && context.state.startedAt === undefined) {
        context.state.startedAt = Date.now();
        context.state.endedAt = undefined;
    }
    const parts = [theme.fg("toolTitle", theme.bold(toolName))];
    if (formatCallBadges) {
        for (const badge of formatCallBadges(args)) {
            parts.push(theme.fg(badge.color, badge.text));
        }
    }
    else {
        if (args.model)
            parts.push(theme.fg("text", args.model));
        if (args.review) {
            parts.push(theme.fg("muted", `[review: ${args.review.target}]`));
        }
        if (args.readOnly || args.review) {
            parts.push(theme.fg("muted", "[read-only]"));
        }
        if (args.newSession)
            parts.push(theme.fg("muted", "[new session]"));
        if (args.context && !args.review) {
            parts.push(theme.fg("muted", "[+context]"));
        }
    }
    const previewSource = args.task ??
        (args.review
            ? args.review.branch
                ? `Review against ${args.review.branch}`
                : args.review.sha
                    ? `Review commit ${args.review.sha}`
                    : (args.review.instructions ?? "Review uncommitted changes")
            : "...");
    const taskPreview = context.expanded
        ? previewSource
        : formatCompactLine(previewSource, 90);
    return new Text(`${parts.join(" ")}\n${theme.fg("dim", `  ${taskPreview}`)}`, 0, 0);
}
export function renderToolResult(result, options, theme, context, formatStatus) {
    const { expanded, isPartial } = options;
    const timerText = getToolTimerText(context.state, isPartial, context.isError, context.durationMs, context.invalidate);
    if (isPartial) {
        const partial = result.details;
        const blocked = partial?.phase === "permission" || partial?.phase === "question";
        const color = blocked
            ? "warning"
            : partial?.phase === "cancelling"
                ? "dim"
                : "accent";
        const glyph = blocked ? "⚠" : "▸";
        const statusParts = [
            theme.fg(color, `${glyph} ${partial?.statusText ?? "Working..."}`),
        ];
        const modelBadge = formatModelBadge(partial?.model, partial?.effort);
        if (modelBadge)
            statusParts.push(theme.fg("text", modelBadge));
        const agentBadge = formatAgentBadge(partial?.agent);
        if (agentBadge)
            statusParts.push(theme.fg("accent", agentBadge));
        if (timerText)
            statusParts.push(theme.fg("dim", timerText));
        const container = new Container();
        container.addChild(new Text(statusParts.join(theme.fg("dim", " · ")), 0, 0));
        for (const planStep of partial?.plan?.slice(0, LIVE_PLAN_LINES) ?? []) {
            container.addChild(new Text(theme.fg(planColor(planStep), formatPlanStepLine(planStep)), 0, 0));
        }
        for (const step of partial?.activities.slice(-LIVE_ACTIVITY_LINES) ?? []) {
            container.addChild(new Text(theme.fg("muted", step), 0, 0));
        }
        const preview = partial?.preview?.trim();
        if (preview) {
            container.addChild(new Spacer(1));
            container.addChild(new Text(theme.fg("toolOutput", preview.split("\n").slice(-LIVE_PREVIEW_LINES).join("\n")), 0, 0));
        }
        return container;
    }
    const details = result.details;
    const fallbackText = result.content
        .filter((content) => content.type === "text" && typeof content.text === "string")
        .map((content) => content.text)
        .join("\n");
    const bodyText = details?.responseText ?? fallbackText;
    const durationLabel = timerText ??
        (details?.durationMs !== undefined
            ? `Took ${formatDuration(details.durationMs)}`
            : undefined);
    const activityCount = details?.activities?.length ?? 0;
    const headerParts = buildSummaryHeaderParts({
        status: details?.status ?? details?.stopReason,
        failed: context.isError,
        model: details?.model,
        effort: details?.effort,
        agent: details?.agent,
        mode: details?.mode,
        modeBadge: details?.modeBadge,
        readOnly: details?.readOnly,
        diff: details?.diff,
        hasContext: Boolean(details?.contextMessages),
        tokenUsage: details?.tokenUsage,
        durationLabel,
        stepCount: !expanded ? activityCount : undefined,
        formatStatus,
    });
    const container = new Container();
    container.addChild(new Text(joinStyledParts(headerParts, theme), 0, 0));
    const planLine = formatPlanFilesLine(details?.planFiles, "Plan", "Plans");
    if (planLine) {
        container.addChild(new Text(theme.fg("accent", planLine), 0, 0));
    }
    if (expanded && details) {
        appendExpandedDetails(container, details, theme);
    }
    if (bodyText) {
        container.addChild(new Spacer(1));
        if (expanded) {
            container.addChild(new Markdown(bodyText, 0, 0, getMarkdownTheme(), {
                color: (value) => theme.fg("toolOutput", value),
            }));
        }
        else {
            const expandHint = context.keyHint("app.tools.expand", "to expand");
            container.addChild(new MarkdownPreviewComponent(bodyText, theme, TOOL_PREVIEW_LINES, (hidden) => theme.fg("muted", `… (${hidden} more lines, ${expandHint})`)));
        }
    }
    return container;
}
export function printDelegationResult(options) {
    const { agentName, result, responseText, hasContext, formatStatus } = options;
    const parts = buildSummaryHeaderParts({
        title: agentName,
        status: result.status,
        failed: false,
        model: result.model,
        effort: result.effort,
        agent: result.agent,
        mode: result.mode,
        modeBadge: result.modeBadge,
        readOnly: result.readOnly,
        diff: result.diff,
        hasContext,
        tokenUsage: result.tokenUsage,
        durationLabel: formatDuration(result.durationMs),
        formatStatus,
    });
    console.log(parts.map((part) => part.text).join(" · "));
    const planLine = formatPlanFilesLine(result.planFiles, "Plan", "Plans");
    if (planLine) {
        console.log(planLine);
    }
    for (const activity of result.activities) {
        console.log(activity);
    }
    console.log("");
    console.log(responseText);
}
/** Open a `@pi-contrib/pi-tui` `form` layout settings screen with RPC fallback. */
export async function openAgentSettingsForm(ctx, fields, options) {
    const schema = defineQuestions(fields);
    const result = await askQuestions(ctx, schema, {
        layout: "form",
        title: options.title,
        description: options.description,
        blockedMessage: options.blockedMessage,
        signal: options.signal,
    });
    if (result.status !== "completed")
        return undefined;
    return result.values;
}
/** Present a permission/approval selection prompt in Pi with `blockedKind: "permission"`. */
export async function promptPermissionSelect(ctx, options) {
    if (options.signal?.aborted)
        return options.onAborted;
    if (options.readOnly || !ctx.hasUI || options.choices.length === 0) {
        return options.onDenied;
    }
    const promptTitle = options.detail
        ? `${options.title}\n${options.detail}`
        : options.title;
    const selected = await ctx.ui.select(promptTitle, options.choices.map((choice) => choice.label), { signal: options.signal, blockedKind: "permission" });
    if (!selected) {
        return options.signal?.aborted ? options.onAborted : options.onDenied;
    }
    const match = options.choices.find((choice) => choice.label === selected);
    return match ? match.decision : options.onDenied;
}
