/** Owns a single lazy warm agent session keyed by workspace (and optional persona/profile key). */
export class SessionManager {
    session;
    sessionKey;
    getActiveSession() {
        return this.session?.isActive() ? this.session : undefined;
    }
    async getOrCreate(key, create) {
        if (this.session && this.sessionKey === key) {
            return this.session;
        }
        await this.reset();
        this.session = create();
        this.sessionKey = key;
        return this.session;
    }
    async reset() {
        const existing = this.session;
        this.session = undefined;
        this.sessionKey = undefined;
        if (existing) {
            await existing.close();
        }
    }
}
