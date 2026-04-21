import { type BashResult, executeBashWithOperations } from "../core/bash-executor.js";
import type { BashExecutor } from "../core/bash-executor-types.js";
import { createLocalBashOperations } from "../core/tools/bash.js";

export class DefaultBashExecutor implements BashExecutor {
	async execute(
		command: string,
		onChunk: ((chunk: string) => void) | undefined,
		context: Parameters<BashExecutor["execute"]>[2],
	): Promise<BashResult> {
		const cwd = context.workspace?.rootPath;
		if (!cwd) {
			throw new Error("No workspace root is configured for bash execution");
		}

		const prefix = context.settingsManager.getShellCommandPrefix();
		const shellPath = context.settingsManager.getShellPath();
		const resolvedCommand = prefix ? `${prefix}\n${command}` : command;

		return executeBashWithOperations(resolvedCommand, cwd, createLocalBashOperations({ shellPath }), {
			onChunk,
		});
	}
}
