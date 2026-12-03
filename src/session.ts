import type { AgentSession } from "./types.ts";

/** Owns a single lazy warm agent session keyed by workspace (and optional persona/profile key). */
export class SessionManager<TSession extends AgentSession> {
  private session: TSession | undefined;
  private sessionKey: string | undefined;

  getActiveSession(): TSession | undefined {
    return this.session?.isActive() ? this.session : undefined;
  }

  async getOrCreate(key: string, create: () => TSession): Promise<TSession> {
    if (this.session && this.sessionKey === key) {
      return this.session;
    }
    await this.reset();
    this.session = create();
    this.sessionKey = key;
    return this.session;
  }

  async reset(): Promise<void> {
    const existing = this.session;
    this.session = undefined;
    this.sessionKey = undefined;
    if (existing) {
      await existing.close();
    }
  }
}
