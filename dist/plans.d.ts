export declare const PLANS_DIR_REL = ".agents/plans";
export declare const MAX_PLAN_FILE_BYTES: number;
export type PlanArtifactInput = {
    kind: "file";
    /** External file path (absolute or ~/...) to mirror into .agents/plans/. */
    sourcePath: string;
    /** Optional inline fallback content if sourcePath is missing or unreadable. */
    fallbackContent?: string;
    /** Optional extra stem/label for filename generation. */
    label?: string;
} | {
    kind: "inline";
    /** Markdown plan content to persist into .agents/plans/. */
    content: string;
    /** Optional extra stem/label for filename generation. */
    label?: string;
    /** Optional per-session key to update an inline plan in place. */
    sourceKey?: string;
};
export type MaterializePlansOptions = {
    session: object;
    cwd: string;
    agentSlug: string;
    task: string;
    text: string;
    artifacts: readonly PlanArtifactInput[];
    now?: Date;
};
export type MaterializePlansResult = {
    planFiles: string[];
    rewrittenText: string;
};
/**
 * Lazily append `<relToRepo>/.agents/plans/` to `.git/info/exclude` if `cwd` is
 * inside a git repository and the directory is neither tracked nor already
 * ignored. Never throws.
 */
export declare function ensurePlansGitExclude(cwd: string): Promise<void>;
/**
 * Build a deterministic, human-readable plan filename:
 * `YYYY-MM-DD-HHMM-<agentSlug>-<slug>.md`.
 */
export declare function buildPlanFilename(options: {
    agentSlug: string;
    task: string;
    sourceBasename?: string;
    now?: Date;
}): string;
/**
 * Rewrite mirrored out-of-repo file paths and `file://` URLs in `text` to point
 * to the repo-relative `.agents/plans/...` copy.
 */
export declare function rewritePlanPathsInText(text: string, cwd: string, replacements: ReadonlyArray<{
    sourcePath: string;
    repoRelPath: string;
}>): string;
/**
 * Per-session store that mirrors external plan/artifact files and persists
 * inline plans into `<cwd>/.agents/plans/`, keeping revisions in place within
 * the same warm session.
 */
export declare class PlanStore {
    private readonly sessionMaps;
    private getSessionMap;
    materialize(options: MaterializePlansOptions): Promise<MaterializePlansResult>;
}
