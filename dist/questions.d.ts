import { type AnyField, type AskContext } from "@pi-contrib/pi-tui";
import type { AgentQuestion, DelegationResult, QuestionAnswer, QuestionAnswersDisplay } from "./types.ts";
export declare const DEFAULT_SKIP_ANSWER = "No preference, use your recommendation.";
export declare const DEFAULT_FINISH_ANSWER = "Not answered: the user finished the questions early; use your recommendation.";
export type CollectQuestionsOptions = {
    agentName: string;
    signal: AbortSignal | undefined;
    allowSkip?: boolean;
    skipLabel?: string;
    skipAnswer?: string;
    finishLabel?: string;
    finishAnswer?: string;
    finishedNote?: string;
    blockedMessage?: string;
};
export type CollectedQuestions = {
    status: "completed" | "finished";
    answers: QuestionAnswer[];
    answersById: Record<string, string>;
    finished: boolean;
    prompt: string;
};
/** Format structured question answers as a numbered follow-up prompt. */
export declare function formatQuestionAnswers(answers: QuestionAnswer[]): string;
/** Map one runtime agent question into a `@pi-contrib/pi-tui` field definition. */
export declare function buildQuestionField(item: AgentQuestion): AnyField;
/**
 * Ask an agent's structured questions through `@pi-contrib/pi-tui` (`AskPanel`
 * in TUI mode, plain dialogs in RPC mode). Returns undefined when there are no
 * questions, no UI, or the user cancels/aborts.
 */
export declare function collectAgentQuestions(questions: AgentQuestion[], ctx: AskContext, options: CollectQuestionsOptions): Promise<CollectedQuestions | undefined>;
/** Combine multi-round post-turn question/answer results into a single tool result. */
export declare function mergeDelegationRounds(rounds: DelegationResult[], answerPrompts: string[], agentName?: string): DelegationResult;
export type DelegationLoopResult = {
    rounds: DelegationResult[];
    answerPrompts: string[];
    dismissedQuestions: boolean;
};
/**
 * Multi-round delegation loop for agents whose questions arrive as completed
 * turn outputs (e.g. Antigravity's `ask_question` tool).
 */
export declare function runDelegationLoop(options: {
    agentName: string;
    initialTask: string;
    ctx: AskContext;
    signal: AbortSignal | undefined;
    allowQuestions: boolean;
    skipAnswer?: string;
    skipLabel?: string;
    finishLabel?: string;
    finishedNote?: string;
    blockedMessage?: string;
    runTurn: (turn: {
        task: string;
        roundIndex: number;
        questionAnswers?: QuestionAnswersDisplay;
    }) => Promise<DelegationResult | undefined>;
}): Promise<DelegationLoopResult>;
