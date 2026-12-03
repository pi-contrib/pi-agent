import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { type Static, Type } from "typebox";
import type { ReviewTarget } from "./types.ts";
export declare const reviewTargetSchema: Type.TObject<{
    target: Type.TUnion<[Type.TLiteral<"uncommittedChanges">, Type.TLiteral<"baseBranch">, Type.TLiteral<"commit">, Type.TLiteral<"custom">]>;
    branch: Type.TOptional<Type.TString>;
    sha: Type.TOptional<Type.TString>;
    title: Type.TOptional<Type.TString>;
    instructions: Type.TOptional<Type.TString>;
}>;
export type ReviewTargetParam = Static<typeof reviewTargetSchema>;
export declare function formatReviewTargetLabel(target: ReviewTarget): string;
export declare function resolveToolReviewTarget(review: ReviewTargetParam, fallbackTask: string | undefined): ReviewTarget | {
    error: string;
};
export declare function listGitBranches(cwd: string): Promise<string[]>;
export declare function listRecentCommits(cwd: string): Promise<Array<{
    sha: string;
    title: string;
}>>;
/** Interactively pick a code review target (uncommitted, branch, commit, or custom). */
export declare function showReviewPicker(ctx: Pick<ExtensionCommandContext, "cwd" | "ui">, agentName: string): Promise<ReviewTarget | undefined>;
