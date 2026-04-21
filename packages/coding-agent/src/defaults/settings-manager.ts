import { getAgentDir } from "../config.js";
import { FileSettingsStorage, SettingsManager } from "../core/settings-manager.js";

export function createDefaultSettingsManager(cwd: string, agentDir: string = getAgentDir()): SettingsManager {
	return SettingsManager.fromStorage(new FileSettingsStorage(cwd, agentDir));
}
