import { type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type TSchema } from "typebox";
import type { AgentAdapter, AgentSession, BaseToolParams } from "./types.ts";
/**
 * Create a Pi extension from a capability-driven external-agent adapter.
 * Wires lifecycle hooks, warm session management, tool + slash command,
 * bare action menu, `SettingsList` settings panel with Pi settings persistence,
 * live streaming panel, and silent `CustomMessage` injection.
 */
export declare function createAgentExtension<TSession extends AgentSession, TState extends {
    shareContext: boolean;
}, TExtraParams extends Record<string, TSchema> = Record<string, never>, TToolParams extends BaseToolParams = BaseToolParams>(adapter: AgentAdapter<TSession, TState, TExtraParams, TToolParams>): (pi: ExtensionAPI) => void;
