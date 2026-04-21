import type { ToolProvider } from "../core/tool-provider.js";
import { createAllToolDefinitions, type ToolsOptions } from "../core/tools/index.js";

export interface DefaultToolProviderOptions {
	toolOptions?: ToolsOptions;
}

export class DefaultToolProvider implements ToolProvider {
	constructor(private options: DefaultToolProviderOptions = {}) {}

	getToolDefinitions(context: Parameters<ToolProvider["getToolDefinitions"]>[0]) {
		const cwd = context.workspace?.rootPath;
		if (!cwd) {
			return {};
		}

		const autoResizeImages = context.settingsManager.getImageAutoResize();
		const shellCommandPrefix = context.settingsManager.getShellCommandPrefix();
		const shellPath = context.settingsManager.getShellPath();

		return createAllToolDefinitions(cwd, {
			...this.options.toolOptions,
			read: {
				...(this.options.toolOptions?.read ?? {}),
				autoResizeImages,
			},
			bash: {
				...(this.options.toolOptions?.bash ?? {}),
				commandPrefix: shellCommandPrefix,
				shellPath,
			},
		});
	}
}
