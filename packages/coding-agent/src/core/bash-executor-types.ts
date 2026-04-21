import type { BashResult } from "./bash-executor.js";
import type { SettingsManager } from "./settings-manager.js";
import type { WorkspaceContext } from "./workspace.js";

export interface BashExecutorContext {
	settingsManager: SettingsManager;
	workspace?: WorkspaceContext;
}

export interface BashExecutor {
	execute(
		command: string,
		onChunk: ((chunk: string) => void) | undefined,
		context: BashExecutorContext,
	): Promise<BashResult>;
}
