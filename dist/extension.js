import { defineTool, } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { buildCommandCompletions, filterAgentCommands, parseInlineCommand, shouldSkipContextForTask, showCommandPicker, } from "./commands.js";
import { buildContextContent, ContextTracker, formatPlanFilesLine, truncateForLlm, withContext, } from "./context.js";
import { PlanStore } from "./plans.js";
import { mergeDelegationRounds, runDelegationLoop } from "./questions.js";
import { formatReviewTargetLabel, resolveToolReviewTarget, reviewTargetSchema, showReviewPicker, } from "./review.js";
import { SessionManager } from "./session.js";
import { loadAgentSettings, resolveAgentSettingsPath, saveAgentSettings, showAgentSettings, } from "./settings.js";
import { combineSignals, isCancelledError } from "./transport.js";
import { AgentLivePanel, formatDiffBadge, printDelegationResult, renderMessageCard, renderToolCall, renderToolResult, } from "./ui.js";
const DELEGATE_ACTION = "Delegate task...";
const DEFAULT_COMMANDS_ACTION = "Commands...";
const SETTINGS_ACTION = "Settings...";
const RESET_ACTION = "Reset session";
function toDetails(taskLabel, result, responseText, options = {}) {
    const details = {
        delegated: true,
        task: taskLabel,
        model: result.model,
        effort: result.effort,
        agent: result.agent,
        mode: result.mode,
        modeBadge: result.modeBadge,
        activities: result.activities,
        plan: result.plan,
        diff: result.diff,
        tokenUsage: result.tokenUsage,
        costUsd: result.costUsd,
        steeredNotes: result.steeredNotes,
        planReturned: result.planReturned,
        planFiles: result.planFiles,
        contextMessages: options.preamble?.messageCount,
        contextOmitted: options.preamble?.omittedCount || undefined,
        questionAnswers: options.questionAnswers,
        responseText,
        durationMs: result.durationMs,
        readOnly: result.readOnly,
    };
    if (options.useStopReasonField) {
        details.stopReason = result.status;
    }
    else {
        details.status = result.status;
    }
    return details;
}
/**
 * Create a Pi extension from a capability-driven external-agent adapter.
 * Wires lifecycle hooks, warm session management, tool + slash command,
 * bare action menu, `SettingsList` settings panel with Pi settings persistence,
 * live streaming panel, and silent `CustomMessage` injection.
 */
export function createAgentExtension(adapter) {
    return function agentExtension(pi) {
        const manager = new SessionManager();
        const contextTracker = new ContextTracker({
            excludeToolName: adapter.tool.name,
            excludeCustomType: adapter.customMessageType,
        });
        const planStore = new PlanStore();
        const getSettingsFilePath = () => {
            if (adapter.settings.filePath === false)
                return undefined;
            if (typeof adapter.settings.filePath === "string") {
                return adapter.settings.filePath;
            }
            return resolveAgentSettingsPath();
        };
        const loadPersistedState = () => {
            const nextState = adapter.createInitialState();
            const filePath = getSettingsFilePath();
            if (filePath) {
                const persisted = loadAgentSettings(filePath);
                const namespace = adapter.settings.namespace ?? adapter.commandName;
                const data = persisted?.[namespace];
                if (data && typeof data === "object" && !Array.isArray(data)) {
                    adapter.settings.hydrate(nextState, data);
                }
            }
            return nextState;
        };
        const persistState = () => {
            const filePath = getSettingsFilePath();
            if (!filePath)
                return;
            const existing = loadAgentSettings(filePath) ?? {};
            const namespace = adapter.settings.namespace ?? adapter.commandName;
            existing[namespace] = adapter.settings.serialize(state);
            saveAgentSettings(filePath, existing);
        };
        let state = loadPersistedState();
        let lastKnownSession;
        const materializeResultPlans = async (session, cwd, taskLabel, result) => {
            const artifacts = result.planArtifacts;
            if (!artifacts || artifacts.length === 0)
                return result;
            const { planFiles, rewrittenText } = await planStore.materialize({
                session,
                cwd,
                agentSlug: adapter.commandName,
                task: taskLabel,
                text: result.text,
                artifacts,
            });
            const mergedPlanFiles = [
                ...new Set([...(result.planFiles ?? []), ...planFiles]),
            ];
            return {
                ...result,
                text: rewrittenText,
                planArtifacts: undefined,
                planFiles: mergedPlanFiles.length > 0 ? mergedPlanFiles : undefined,
            };
        };
        const getWarmSession = async (cwd) => {
            const key = adapter.getSessionKey
                ? adapter.getSessionKey(cwd, state)
                : cwd;
            return manager.getOrCreate(key, () => adapter.createSession(cwd, state));
        };
        const ensureSession = async (ctx) => {
            const session = await getWarmSession(ctx.cwd);
            await session.ensureConnected(undefined, ctx.signal);
            lastKnownSession = session;
            return session;
        };
        const formatStatusText = (status) => adapter.formatStatus ? adapter.formatStatus(status) : status;
        const emptyResponseText = (status) => `(${adapter.name}: ${formatStatusText(status)}.)`;
        pi.on("session_start", async (event) => {
            if (event.reason !== "startup") {
                state = loadPersistedState();
                await manager.reset();
            }
        });
        pi.on("session_tree", async (event) => {
            if (event.newLeafId !== event.oldLeafId) {
                await manager.reset();
            }
        });
        pi.on("session_shutdown", async () => {
            await manager.reset();
        });
        pi.registerMessageRenderer(adapter.customMessageType, (message, { expanded, outputPad, keyHint }, theme) => {
            if (!message.details)
                return undefined;
            return renderMessageCard(message.details, {
                agentName: adapter.name,
                expanded,
                outputPad,
                expandHint: keyHint("app.tools.expand", "to view steps"),
                theme,
                formatStatus: adapter.formatStatus,
            });
        });
        const toolParameters = Type.Object({
            task: adapter.review
                ? Type.Optional(Type.String({ description: adapter.tool.taskDescription }))
                : Type.String({ description: adapter.tool.taskDescription }),
            ...(adapter.review ? { review: Type.Optional(reviewTargetSchema) } : {}),
            model: Type.Optional(Type.String({
                description: adapter.tool.modelDescription ??
                    `Optional model ID override for ${adapter.name}.`,
            })),
            ...(adapter.tool.extraParameters ?? {}),
            readOnly: Type.Optional(Type.Boolean({
                description: adapter.tool.readOnlyDescription ??
                    `Auto-deny mutating permission prompts for ${adapter.name}.`,
            })),
            newSession: Type.Optional(Type.Boolean({
                description: adapter.tool.newSessionDescription ??
                    `Reset the warm ${adapter.name} session before running this task.`,
            })),
            context: Type.Optional(Type.Boolean({
                description: adapter.tool.contextDescription ??
                    `Share the recent Pi conversation with ${adapter.name} as background (bounded and redacted). Defaults to the sticky /${adapter.commandName} context setting.`,
            })),
        });
        const tool = defineTool({
            name: adapter.tool.name,
            label: adapter.tool.label,
            description: adapter.tool.description,
            promptSnippet: adapter.tool.promptSnippet,
            promptGuidelines: adapter.tool.promptGuidelines,
            executionMode: "sequential",
            parameters: toolParameters,
            renderCall: (args, theme, context) => renderToolCall(adapter.tool.name, args, theme, context, adapter.tool.formatCallBadges),
            renderResult: (result, options, theme, context) => renderToolResult(result, options, theme, context, adapter.formatStatus),
            async execute(_toolCallId, rawParams, signal, onUpdate, ctx) {
                const params = rawParams;
                const effectiveSignal = signal ?? ctx.signal;
                const isReview = Boolean(adapter.review && params.review);
                const emitPartial = (activity) => {
                    const statusText = activity.phase === "permission"
                        ? `Waiting for approval: ${activity.text}`
                        : activity.phase === "question"
                            ? `Waiting for answer: ${activity.text}`
                            : activity.text;
                    const update = onUpdate;
                    update?.({
                        content: [{ type: "text", text: statusText }],
                        details: {
                            partial: true,
                            phase: activity.phase,
                            statusText,
                            model: activity.model,
                            effort: activity.effort,
                            agent: activity.agent,
                            modeBadge: activity.modeBadge,
                            readOnly: activity.readOnly,
                            activities: activity.activities,
                            plan: activity.plan,
                            preview: activity.preview,
                        },
                    });
                };
                const failureResult = (taskLabel, message, cancelled = false, readOnly) => {
                    const status = cancelled
                        ? adapter.useStopReasonField
                            ? "cancelled"
                            : "interrupted"
                        : adapter.useStopReasonField
                            ? undefined
                            : "failed";
                    const details = {
                        delegated: true,
                        task: taskLabel,
                        activities: [],
                        responseText: message,
                        readOnly,
                        ...(adapter.useStopReasonField
                            ? { stopReason: status }
                            : { status }),
                    };
                    return {
                        content: [{ type: "text", text: message }],
                        details,
                        isError: true,
                    };
                };
                let ephemeralSession;
                try {
                    let reviewTarget;
                    let taskLabel = params.task?.trim() ?? "";
                    if (adapter.review && params.review) {
                        const resolved = resolveToolReviewTarget(params.review, params.task);
                        if ("error" in resolved) {
                            return failureResult(taskLabel || "Code review", resolved.error, false, true);
                        }
                        reviewTarget = resolved;
                        taskLabel = formatReviewTargetLabel(resolved);
                    }
                    else if (!taskLabel) {
                        return failureResult("", adapter.review
                            ? "Either 'task' or 'review' must be provided."
                            : "Task must not be empty.");
                    }
                    if (params.newSession && !reviewTarget) {
                        await manager.reset();
                    }
                    const selection = adapter.acquireToolSession
                        ? await adapter.acquireToolSession({
                            cwd: ctx.cwd,
                            state,
                            params,
                            isReview,
                            getWarmSession: () => getWarmSession(ctx.cwd),
                        })
                        : { session: await getWarmSession(ctx.cwd), ephemeral: false };
                    const session = selection.session;
                    if (selection.ephemeral)
                        ephemeralSession = session;
                    const skipContext = shouldSkipContextForTask(taskLabel);
                    const preamble = reviewTarget || skipContext
                        ? undefined
                        : contextTracker.prepare(session, ctx, params.context ?? state.shareContext, adapter.getSessionMessages);
                    let result;
                    let dismissedQuestions = false;
                    if (reviewTarget && adapter.review) {
                        result = await adapter.review.runReview({
                            session,
                            state,
                            target: reviewTarget,
                            source: "tool",
                            params,
                            ctx,
                            signal: effectiveSignal,
                            onActivity: emitPartial,
                        });
                    }
                    else if (adapter.postTurnQuestions) {
                        const loop = await runDelegationLoop({
                            agentName: adapter.name,
                            initialTask: taskLabel,
                            ctx,
                            signal: effectiveSignal,
                            allowQuestions: true,
                            skipAnswer: adapter.postTurnQuestions.skipAnswer,
                            skipLabel: adapter.postTurnQuestions.skipLabel,
                            finishLabel: adapter.postTurnQuestions.finishLabel,
                            finishedNote: adapter.postTurnQuestions.finishedNote,
                            blockedMessage: adapter.postTurnQuestions.blockedMessage,
                            runTurn: async ({ task, roundIndex }) => {
                                const prompt = roundIndex === 0 ? withContext(task, preamble) : task;
                                const round = await materializeResultPlans(session, ctx.cwd, taskLabel, await adapter.runTurn({
                                    session,
                                    state,
                                    prompt,
                                    task,
                                    roundIndex,
                                    source: "tool",
                                    params,
                                    ctx,
                                    signal: effectiveSignal,
                                    onActivity: emitPartial,
                                }));
                                if (roundIndex === 0 && !ephemeralSession) {
                                    contextTracker.markShared(session, preamble);
                                }
                                return round;
                            },
                        });
                        dismissedQuestions = loop.dismissedQuestions;
                        result = mergeDelegationRounds(loop.rounds, loop.answerPrompts, adapter.name);
                    }
                    else {
                        result = await materializeResultPlans(session, ctx.cwd, taskLabel, await adapter.runTurn({
                            session,
                            state,
                            prompt: withContext(taskLabel, preamble),
                            task: taskLabel,
                            roundIndex: 0,
                            source: "tool",
                            params,
                            ctx,
                            signal: effectiveSignal,
                            onActivity: emitPartial,
                        }));
                        if (!ephemeralSession) {
                            contextTracker.markShared(session, preamble);
                        }
                    }
                    if (!ephemeralSession && session.isActive()) {
                        lastKnownSession = session;
                    }
                    const responseText = result.text || emptyResponseText(result.status);
                    const extraMeta = adapter.formatContextMeta?.(result);
                    const llmParts = [];
                    const planLine = formatPlanFilesLine(result.planFiles);
                    if (planLine)
                        llmParts.push(planLine);
                    if (extraMeta?.llmPrefix)
                        llmParts.push(extraMeta.llmPrefix);
                    llmParts.push(responseText);
                    if (dismissedQuestions && adapter.postTurnQuestions) {
                        llmParts.push(adapter.postTurnQuestions.dismissedNote);
                    }
                    if (result.diff && result.diff.files.length > 0) {
                        llmParts.push(`Changed files (${formatDiffBadge(result.diff) ?? ""}): ${result.diff.files.join(", ")}`);
                    }
                    return {
                        content: [
                            { type: "text", text: truncateForLlm(llmParts.join("\n\n")) },
                        ],
                        details: toDetails(taskLabel, result, responseText, {
                            preamble,
                            useStopReasonField: adapter.useStopReasonField,
                        }),
                    };
                }
                catch (error) {
                    const message = error instanceof Error
                        ? error.message
                        : `${adapter.name} delegation failed.`;
                    return failureResult(params.task ?? "Code review", message, isCancelledError(error), params.readOnly);
                }
                finally {
                    await ephemeralSession?.close();
                }
            },
        });
        pi.registerTool(tool);
        const publishSlashResult = (taskLabel, result, ctx, options = {}) => {
            const responseText = result.text || "No response text was returned.";
            if (ctx.mode === "print") {
                printDelegationResult({
                    agentName: adapter.name,
                    result,
                    responseText,
                    hasContext: Boolean(options.preamble),
                    formatStatus: adapter.formatStatus,
                });
                return;
            }
            const extraMeta = adapter.formatContextMeta?.(result);
            pi.sendMessage({
                customType: adapter.customMessageType,
                content: buildContextContent({
                    tagName: adapter.contextTagName,
                    agentName: adapter.name,
                    task: taskLabel,
                    result,
                    attrs: extraMeta?.attrs,
                    metaLines: extraMeta?.metaLines,
                    formatStatus: adapter.formatStatus,
                    useStopReasonAttr: adapter.useStopReasonField,
                }),
                display: true,
                details: toDetails(taskLabel, result, responseText, {
                    preamble: options.preamble,
                    questionAnswers: options.questionAnswers,
                    useStopReasonField: adapter.useStopReasonField,
                }),
            }, { triggerTurn: false });
        };
        const runWithPanel = async (options) => {
            const { session, label, initialMeta, questionAnswers, steerable, ctx, run, } = options;
            if (!(ctx.mode === "tui" && ctx.hasUI)) {
                return run(ctx.signal, undefined);
            }
            const localAbort = new AbortController();
            const turnSignal = combineSignals(localAbort.signal, ctx.signal);
            const steerDismiss = new AbortController();
            let steerInFlight = false;
            const outcome = await ctx.ui.custom((tui, theme, keybindings, done) => {
                const handleSteer = steerable && adapter.steering && session.steerTurn
                    ? () => {
                        if (steerInFlight || !session.canSteerActiveTurn?.())
                            return;
                        steerInFlight = true;
                        void ctx.ui
                            .input(adapter.steering?.promptTitle ?? `Steer ${adapter.name}:`, adapter.steering?.placeholder ??
                            "Course-correct active turn...", { signal: steerDismiss.signal })
                            .then(async (note) => {
                            const trimmed = note?.trim();
                            if (!trimmed)
                                return;
                            try {
                                await session.steerTurn?.(trimmed);
                            }
                            catch {
                                ctx.ui.notify("Turn already finished — steering was not sent.", "warning");
                            }
                        })
                            .finally(() => {
                            steerInFlight = false;
                        });
                    }
                    : undefined;
                const panel = new AgentLivePanel({
                    tui,
                    theme,
                    keybindings,
                    agentName: adapter.name,
                    task: label,
                    initial: initialMeta,
                    questionAnswers,
                    onCancel: () => {
                        steerDismiss.abort();
                        localAbort.abort();
                    },
                    onSteer: handleSteer,
                });
                run(turnSignal, (activity) => panel.update(activity))
                    .then((res) => {
                    steerDismiss.abort();
                    done({ ok: true, result: res });
                })
                    .catch((error) => {
                    steerDismiss.abort();
                    done({ ok: false, error });
                });
                return panel;
            });
            if (!outcome)
                return undefined;
            if (!outcome.ok)
                throw outcome.error;
            return outcome.result;
        };
        const runSlashSingleTurn = async (options) => {
            const { task, roundIndex, ctx, slashOverride, initialMeta, questionAnswers, skipContext, } = options;
            const session = await getWarmSession(ctx.cwd);
            const shouldSkipContext = skipContext === true || shouldSkipContextForTask(task);
            const preamble = shouldSkipContext
                ? undefined
                : contextTracker.prepare(session, ctx, state.shareContext, adapter.getSessionMessages);
            const prompt = withContext(task, preamble);
            const resolvedInitialMeta = initialMeta ??
                adapter.getInitialPanelMeta?.(session, state, slashOverride);
            const rawResult = await runWithPanel({
                session,
                label: task,
                initialMeta: resolvedInitialMeta,
                questionAnswers,
                steerable: Boolean(adapter.steering),
                ctx,
                run: (signal, onActivity) => adapter.runTurn({
                    session,
                    state,
                    prompt,
                    task,
                    roundIndex,
                    source: "slash",
                    slashOverride,
                    ctx,
                    signal,
                    onActivity,
                }),
            });
            if (!rawResult) {
                ctx.ui.notify(`${adapter.name} delegation cancelled.`, "info");
                return undefined;
            }
            const result = await materializeResultPlans(session, ctx.cwd, task, rawResult);
            if (session.isActive())
                lastKnownSession = session;
            contextTracker.markShared(session, preamble);
            publishSlashResult(task, result, ctx, { preamble, questionAnswers });
            return result;
        };
        const runSlashTask = async (initialTask, ctx, options = {}) => {
            if (adapter.postTurnQuestions) {
                await runDelegationLoop({
                    agentName: adapter.name,
                    initialTask,
                    ctx,
                    signal: ctx.signal,
                    allowQuestions: ctx.hasUI && ctx.mode !== "print",
                    skipAnswer: adapter.postTurnQuestions.skipAnswer,
                    skipLabel: adapter.postTurnQuestions.skipLabel,
                    finishLabel: adapter.postTurnQuestions.finishLabel,
                    finishedNote: adapter.postTurnQuestions.finishedNote,
                    blockedMessage: adapter.postTurnQuestions.blockedMessage,
                    runTurn: ({ task, roundIndex, questionAnswers }) => runSlashSingleTurn({
                        task,
                        roundIndex,
                        ctx,
                        slashOverride: options.slashOverride,
                        initialMeta: options.initialMeta,
                        questionAnswers,
                        skipContext: roundIndex === 0 ? options.skipContext : undefined,
                    }),
                });
                return;
            }
            await runSlashSingleTurn({
                task: initialTask,
                roundIndex: 0,
                ctx,
                slashOverride: options.slashOverride,
                initialMeta: options.initialMeta,
                skipContext: options.skipContext,
            });
        };
        const runSlashReview = async (target, ctx) => {
            const review = adapter.review;
            if (!review)
                return;
            const taskLabel = formatReviewTargetLabel(target);
            const session = await getWarmSession(ctx.cwd);
            const initialMeta = review.getInitialPanelMeta?.(session, state) ?? {
                ...(adapter.getInitialPanelMeta?.(session, state) ?? {}),
                readOnly: true,
            };
            const result = await runWithPanel({
                session,
                label: taskLabel,
                initialMeta,
                steerable: false,
                ctx,
                run: (signal, onActivity) => review.runReview({
                    session,
                    state,
                    target,
                    source: "slash",
                    ctx,
                    signal,
                    onActivity,
                }),
            });
            if (!result) {
                ctx.ui.notify(`${adapter.name} code review cancelled.`, "info");
                return;
            }
            if (session.isActive())
                lastKnownSession = session;
            publishSlashResult(taskLabel, result, ctx);
        };
        const showSettings = async (ctx) => {
            await showAgentSettings(ctx, {
                agentName: adapter.name,
                title: adapter.settings.title ?? `${adapter.name} settings`,
                description: adapter.settings.description ??
                    `Saved globally · defaults for /${adapter.commandName} and the ${adapter.tool.name} tool`,
                blockedMessage: adapter.settings.blockedMessage ??
                    `Configuring ${adapter.name} settings`,
                signal: ctx.signal,
                getItems: () => adapter.settings.getItems({
                    state,
                    activeSession: manager.getActiveSession(),
                    lastKnownSession,
                }),
                getChangeContext: (signal = ctx.signal) => ({
                    state,
                    activeSession: manager.getActiveSession(),
                    lastKnownSession,
                    signal,
                    ensureSession: () => ensureSession({ cwd: ctx.cwd, signal }),
                    resetSession: () => manager.reset(),
                    notifyError: (message) => ctx.ui.notify(message, "error"),
                }),
                persist: persistState,
            });
        };
        const hasCommandsCapability = Boolean(adapter.commands || adapter.review);
        const commandsMenuLabel = adapter.commands?.menuLabel ?? DEFAULT_COMMANDS_ACTION;
        const resolveAdapterCommands = (session) => {
            const rawCommands = [];
            const adapterBuiltins = adapter.commands?.getBuiltinCommands?.({
                activeSession: manager.getActiveSession(),
                lastKnownSession,
                state,
            }) ?? [];
            const hasCustomReview = adapterBuiltins.some((cmd) => {
                const trimmed = cmd.name.trim();
                const prefix = cmd.prefix ?? (trimmed.startsWith("$") ? "$" : "/");
                return (prefix === "/" &&
                    trimmed.replace(/^[/$]+/, "").toLowerCase() === "review");
            });
            if (adapter.review && !hasCustomReview) {
                rawCommands.push({
                    name: "review",
                    prefix: "/",
                    description: "Run a code review",
                    group: "builtin",
                    input: "custom",
                    skipContext: true,
                    run: (api) => api.runReviewPicker(),
                });
            }
            for (const cmd of adapterBuiltins) {
                rawCommands.push({ ...cmd, group: "builtin" });
            }
            if (session && adapter.commands?.getDiscoveredCommands) {
                for (const cmd of adapter.commands.getDiscoveredCommands(session, state)) {
                    rawCommands.push({
                        ...cmd,
                        group: cmd.group ?? "discovered",
                    });
                }
            }
            return filterAgentCommands(rawCommands, {
                denylist: adapter.commands?.denylist,
                extraDenylist: adapter.commands?.extraDenylist,
            });
        };
        const createCommandApi = (ctx, wasSessionActive) => ({
            ctx,
            state,
            wasSessionActive,
            runSlashTask: (task, opts) => runSlashTask(task, ctx, opts),
            getActiveSession: () => manager.getActiveSession(),
            ensureSession: () => ensureSession(ctx),
            resetSession: () => manager.reset(),
            async runReviewPicker() {
                if (!adapter.review)
                    return "continue";
                if (!ctx.hasUI) {
                    ctx.ui.notify(`${adapter.name} code review picker requires an interactive UI.`, "warning");
                    return "done";
                }
                const target = await showReviewPicker(ctx, adapter.name);
                if (!target)
                    return "continue";
                await runSlashReview(target, ctx);
                return "done";
            },
            async runSlashReview(target) {
                await runSlashReview(target, ctx);
            },
        });
        const formatCommandEditorTitle = (command) => {
            if (command.argumentHint) {
                return `${adapter.name} ${command.token} — ${command.argumentHint}:`;
            }
            if (command.input === "optional") {
                return `${adapter.name} ${command.token} (leave blank to run without arguments):`;
            }
            return `${adapter.name} ${command.token}:`;
        };
        const executeResolvedCommand = async (command, args, ctx, wasSessionActive) => {
            if (command.run) {
                const outcome = await command.run(createCommandApi(ctx, wasSessionActive), args);
                return outcome === "continue" ? "continue" : "done";
            }
            const prompt = args ? `${command.token} ${args}` : command.token;
            await runSlashTask(prompt, ctx, { skipContext: command.skipContext });
            return "done";
        };
        const showCommandsMenu = async (ctx) => {
            const wasSessionActive = Boolean(manager.getActiveSession());
            const session = adapter.commands?.getDiscoveredCommands
                ? await ensureSession(ctx)
                : manager.getActiveSession();
            for (;;) {
                const commands = resolveAdapterCommands(session);
                if (commands.length === 0) {
                    ctx.ui.notify(`No ${adapter.name} commands available.`, "info");
                    return "continue";
                }
                const picked = await showCommandPicker(ctx, commands, {
                    agentName: adapter.name,
                    signal: ctx.signal,
                });
                if (!picked)
                    return "continue";
                if (picked.input === "custom" || picked.input === "none") {
                    const outcome = await executeResolvedCommand(picked, "", ctx, wasSessionActive);
                    if (outcome === "done")
                        return "done";
                    continue;
                }
                const drafted = await ctx.ui.editor(formatCommandEditorTitle(picked));
                if (drafted === undefined)
                    continue;
                const trimmed = drafted.trim();
                if (!trimmed && picked.input === "required")
                    continue;
                const outcome = await executeResolvedCommand(picked, trimmed, ctx, wasSessionActive);
                if (outcome === "done")
                    return "done";
            }
        };
        const dispatchInlineCommand = async (rawTask, ctx) => {
            if (!hasCommandsCapability)
                return false;
            const parsed = parseInlineCommand(rawTask);
            if (!parsed)
                return false;
            const wasSessionActive = Boolean(manager.getActiveSession());
            const findMatch = (commands) => commands.find((cmd) => cmd.prefix === parsed.prefix &&
                cmd.name.toLowerCase() === parsed.name.toLowerCase());
            let matched = findMatch(resolveAdapterCommands(manager.getActiveSession()));
            if (!matched &&
                !manager.getActiveSession() &&
                adapter.commands?.getDiscoveredCommands) {
                const session = await ensureSession(ctx);
                matched = findMatch(resolveAdapterCommands(session));
            }
            if (!matched)
                return false;
            let commandArgs = parsed.args;
            if (!commandArgs && matched.input === "required") {
                if (!ctx.hasUI) {
                    ctx.ui.notify(`Usage: /${adapter.commandName} ${matched.token} ${matched.argumentHint ?? "<args>"}`, "warning");
                    return true;
                }
                const drafted = await ctx.ui.editor(formatCommandEditorTitle(matched));
                const trimmed = drafted?.trim();
                if (!trimmed)
                    return true;
                commandArgs = trimmed;
            }
            await executeResolvedCommand(matched, commandArgs, ctx, wasSessionActive);
            return true;
        };
        const showCommandMenu = async (ctx) => {
            const extraActions = adapter.extraMenuActions ?? [];
            for (;;) {
                const statusTitle = adapter.describeStatus({
                    activeSession: manager.getActiveSession(),
                    lastKnownSession,
                    state,
                });
                const options = [
                    DELEGATE_ACTION,
                    ...(hasCommandsCapability ? [commandsMenuLabel] : []),
                    ...extraActions.map((action) => action.label),
                    SETTINGS_ACTION,
                    ...(manager.getActiveSession() ? [RESET_ACTION] : []),
                ];
                const choice = await ctx.ui.select(statusTitle, options);
                if (!choice)
                    return;
                if (choice === SETTINGS_ACTION) {
                    await showSettings(ctx);
                    continue;
                }
                if (choice === RESET_ACTION) {
                    await manager.reset();
                    ctx.ui.notify(`${adapter.name} session reset.`, "info");
                    continue;
                }
                if (choice === commandsMenuLabel && hasCommandsCapability) {
                    const outcome = await showCommandsMenu(ctx);
                    if (outcome === "done")
                        return;
                    continue;
                }
                const matchedExtra = extraActions.find((action) => action.label === choice);
                if (matchedExtra) {
                    const outcome = await matchedExtra.run({
                        ctx,
                        state,
                        runSlashTask: (task, opts) => runSlashTask(task, ctx, opts),
                        getActiveSession: () => manager.getActiveSession(),
                        ensureSession: () => ensureSession(ctx),
                        resetSession: () => manager.reset(),
                    });
                    if (outcome === "done")
                        return;
                    continue;
                }
                const promptTitle = adapter.delegatePromptTitle
                    ? adapter.delegatePromptTitle(state)
                    : `Delegate task to ${adapter.name}:`;
                const drafted = await ctx.ui.editor(promptTitle);
                const task = drafted?.trim();
                if (!task)
                    continue;
                await runSlashTask(task, ctx);
                return;
            }
        };
        pi.registerCommand(adapter.commandName, {
            description: adapter.commandDescription,
            ...(hasCommandsCapability
                ? {
                    getArgumentCompletions: (argumentPrefix) => buildCommandCompletions(resolveAdapterCommands(manager.getActiveSession() ?? lastKnownSession), argumentPrefix),
                }
                : {}),
            handler: async (args, ctx) => {
                const task = args.trim();
                try {
                    if (!task) {
                        if (ctx.hasUI && (ctx.mode === "tui" || ctx.mode === "rpc")) {
                            await showCommandMenu(ctx);
                        }
                        else {
                            ctx.ui.notify(`Usage: /${adapter.commandName} <task>`, "warning");
                        }
                        return;
                    }
                    if (await dispatchInlineCommand(task, ctx)) {
                        return;
                    }
                    await runSlashTask(task, ctx);
                }
                catch (error) {
                    if (isCancelledError(error)) {
                        ctx.ui.notify(`${adapter.name} delegation cancelled.`, "info");
                        return;
                    }
                    const message = error instanceof Error
                        ? error.message
                        : `${adapter.name} delegation failed.`;
                    ctx.ui.notify(message, "error");
                }
            },
        });
    };
}
