import type { AgentSession } from "./types.ts";
/** Owns a single lazy warm agent session keyed by workspace (and optional persona/profile key). */
export declare class SessionManager<TSession extends AgentSession> {
    private session;
    private sessionKey;
    getActiveSession(): TSession | undefined;
    getOrCreate(key: string, create: () => TSession): Promise<TSession>;
    reset(): Promise<void>;
}
