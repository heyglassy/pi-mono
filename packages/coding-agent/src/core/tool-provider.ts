import type { ToolDefinition } from "./extensions/types.js";
import type { SettingsManager } from "./settings-manager.js";
import type { WorkspaceContext } from "./workspace.js";

export interface ToolProviderContext {
	settingsManager: SettingsManager;
	workspace?: WorkspaceContext;
}

export interface ToolProvider {
	getToolDefinitions(
		context: ToolProviderContext,
	): Promise<Record<string, ToolDefinition>> | Record<string, ToolDefinition>;
}
