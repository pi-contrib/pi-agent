import {
  type AnyField,
  type AskContext,
  askQuestions,
  defineQuestions,
  question,
  splitRecommended,
} from "@pi-contrib/pi-tui";
import { AgentError } from "./transport.ts";
import type {
  AgentQuestion,
  DelegationResult,
  QuestionAnswer,
  QuestionAnswersDisplay,
} from "./types.ts";

export const DEFAULT_SKIP_ANSWER = "No preference, use your recommendation.";
export const DEFAULT_FINISH_ANSWER =
  "Not answered: the user finished the questions early; use your recommendation.";

const ANSWERS_HEADING = "Answers to your questions:";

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
export function formatQuestionAnswers(answers: QuestionAnswer[]): string {
  const lines = [ANSWERS_HEADING];
  answers.forEach(({ question: prompt, answer }, index) => {
    lines.push(`${index + 1}. ${prompt}`);
    // Typed answers may span lines; indent continuations under "Answer:".
    lines.push(`   Answer: ${answer.replace(/\r?\n/g, "\n           ")}`);
  });
  return lines.join("\n");
}

/** Map one runtime agent question into a `@pi-contrib/pi-tui` field definition. */
export function buildQuestionField(item: AgentQuestion): AnyField {
  const badge = item.header || undefined;
  if (item.options.length === 0) {
    return question.text({
      prompt: item.question,
      badge,
      warning: item.warning,
      secret: item.secret || undefined,
      allowSkip: true,
    });
  }

  const options = item.options.map((raw) => {
    const { label, recommended } = splitRecommended(raw.label);
    return {
      value: label,
      label,
      description: raw.description || undefined,
      recommended,
    };
  });

  const warning =
    item.warning ??
    (item.secret
      ? "Marked as secret, but option selection will be visible on screen."
      : undefined);

  return item.multiSelect
    ? question.multiselect({
        prompt: item.question,
        badge,
        warning,
        options,
        allowOther: item.allowOther ?? true,
      })
    : question.select({
        prompt: item.question,
        badge,
        warning,
        options,
        allowOther: item.allowOther ?? true,
      });
}

/**
 * Ask an agent's structured questions through `@pi-contrib/pi-tui` (`AskPanel`
 * in TUI mode, plain dialogs in RPC mode). Returns undefined when there are no
 * questions, no UI, or the user cancels/aborts.
 */
export async function collectAgentQuestions(
  questions: AgentQuestion[],
  ctx: AskContext,
  options: CollectQuestionsOptions,
): Promise<CollectedQuestions | undefined> {
  if (questions.length === 0 || options.signal?.aborted || !ctx.hasUI) {
    return undefined;
  }

  const schema = defineQuestions(
    Object.fromEntries(
      questions.map((item): [string, AnyField] => [
        item.id,
        buildQuestionField(item),
      ]),
    ),
  );

  const allowSkip = options.allowSkip ?? true;
  const result = await askQuestions(ctx, schema, {
    layout: "sequential",
    title: `${options.agentName} asks`,
    allowSkip,
    skipLabel: options.skipLabel ?? `Skip (let ${options.agentName} decide)`,
    finishLabel:
      "finishLabel" in options ? options.finishLabel : "Finish questions",
    blockedMessage:
      options.blockedMessage ??
      `${options.agentName} is waiting for your answers`,
    signal: options.signal,
  });

  if (result.status === "cancelled" || options.signal?.aborted) {
    return undefined;
  }

  const skipAnswer = options.skipAnswer ?? DEFAULT_SKIP_ANSWER;
  const finishAnswer = options.finishAnswer ?? skipAnswer;
  const answers: QuestionAnswer[] = [];
  const answersById: Record<string, string> = {};

  for (const item of questions) {
    const value = result.values[item.id];
    const meta = result.meta[item.id];
    let answer: string;
    if (meta?.kind === "unreached") {
      answer = finishAnswer;
    } else if (meta?.kind === "skipped" || value === undefined) {
      answer = skipAnswer;
    } else {
      answer = Array.isArray(value) ? value.join("; ") : String(value);
    }
    answers.push({ question: item.question, answer });
    answersById[item.id] = answer;
  }

  const finished = result.status === "finished";
  const formatted = formatQuestionAnswers(answers);
  const prompt =
    finished && options.finishedNote
      ? `${formatted}\n\n${options.finishedNote}`
      : formatted;

  return {
    status: result.status,
    answers,
    answersById,
    finished,
    prompt,
  };
}

/** Combine multi-round post-turn question/answer results into a single tool result. */
export function mergeDelegationRounds(
  rounds: DelegationResult[],
  answerPrompts: string[],
  agentName = "Agent",
): DelegationResult {
  const last = rounds[rounds.length - 1];
  if (!last) throw new AgentError(`${agentName} returned no result.`);
  if (rounds.length === 1) return last;
  const planFiles = [
    ...new Set(rounds.flatMap((round) => round.planFiles ?? [])),
  ];
  return {
    ...last,
    text: rounds
      .flatMap((round, index) => [
        round.text,
        answerPrompts[index]
          ? answerPrompts[index].replace(ANSWERS_HEADING, "User answered:")
          : "",
      ])
      .filter(Boolean)
      .join("\n\n---\n\n"),
    activities: rounds.flatMap((round) => round.activities),
    planFiles: planFiles.length > 0 ? planFiles : undefined,
    durationMs: rounds.reduce((total, round) => total + round.durationMs, 0),
  };
}

export type DelegationLoopResult = {
  rounds: DelegationResult[];
  answerPrompts: string[];
  dismissedQuestions: boolean;
};

/**
 * Multi-round delegation loop for agents whose questions arrive as completed
 * turn outputs (e.g. Antigravity's `ask_question` tool).
 */
export async function runDelegationLoop(options: {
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
}): Promise<DelegationLoopResult> {
  const rounds: DelegationResult[] = [];
  const answerPrompts: string[] = [];
  let dismissedQuestions = false;
  let finishedAsking = false;
  let task = options.initialTask;
  let questionAnswers: QuestionAnswersDisplay | undefined;

  for (let roundIndex = 0; ; roundIndex += 1) {
    const round = await options.runTurn({ task, roundIndex, questionAnswers });
    if (!round) break;
    rounds.push(round);
    const pendingQuestions = round.questions ?? [];
    if (!options.allowQuestions || finishedAsking) break;
    const collected = await collectAgentQuestions(
      pendingQuestions,
      options.ctx,
      {
        agentName: options.agentName,
        signal: options.signal,
        skipAnswer: options.skipAnswer,
        skipLabel: options.skipLabel,
        finishLabel: options.finishLabel,
        finishedNote: options.finishedNote,
        blockedMessage: options.blockedMessage,
      },
    );
    if (!collected) {
      dismissedQuestions = pendingQuestions.length > 0 && options.ctx.hasUI;
      break;
    }
    answerPrompts.push(collected.prompt);
    task = collected.prompt;
    questionAnswers = {
      answers: collected.answers,
      finished: collected.finished,
    };
    finishedAsking = collected.finished;
  }

  return { rounds, answerPrompts, dismissedQuestions };
}
