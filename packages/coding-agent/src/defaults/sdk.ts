import { join } from "node:path";
import { getAgentDir } from "../config.js";
import type { AgentSessionRuntimeDiagnostic } from "../core/agent-session-services.js";
import {
	DefaultResourceLoader,
	type DefaultResourceLoaderOptions,
	type ResourceLoader,
} from "../core/resource-loader.js";
import type { CreateAgentSessionOptions, CreateAgentSessionResult } from "../core/sdk.js";
import { createAgentSession } from "../core/sdk.js";
import { getDefaultSessionDir, SessionManager } from "../core/session-manager.js";
import { createDefaultAuthStorage } from "./auth-storage.js";
import { DefaultBashExecutor } from "./bash-executor.js";
import { createDefaultModelRegistry } from "./model-registry.js";
import { createDefaultSettingsManager } from "./settings-manager.js";
import { DefaultToolProvider } from "./tool-provider.js";

export interface CreateDefaultAgentSessionOptions extends Omit<CreateAgentSessionOptions, "workspace"> {
	cwd: string;
	agentDir?: string;
	extensionFlagValues?: Map<string, boolean | string>;
	resourceLoaderOptions?: Omit<DefaultResourceLoaderOptions, "cwd" | "agentDir" | "settingsManager">;
}

export interface DefaultAgentSessionServices {
	cwd: string;
	agentDir: string;
	authStorage: ReturnType<typeof createDefaultAuthStorage>;
	settingsManager: ReturnType<typeof createDefaultSettingsManager>;
	modelRegistry: ReturnType<typeof createDefaultModelRegistry>;
	resourceLoader: ResourceLoader;
	sessionManager: SessionManager;
	diagnostics: AgentSessionRuntimeDiagnostic[];
}

function applyExtensionFlagValues(
	resourceLoader: ResourceLoader,
	extensionFlagValues: Map<string, boolean | string> | undefined,
): AgentSessionRuntimeDiagnostic[] {
	if (!extensionFlagValues) {
		return [];
	}

	const diagnostics: AgentSessionRuntimeDiagnostic[] = [];
	const extensionsResult = resourceLoader.getExtensions();
	const registeredFlags = new Map<string, { type: "boolean" | "string" }>();
	for (const extension of extensionsResult.extensions) {
		for (const [name, flag] of extension.flags) {
			registeredFlags.set(name, { type: flag.type });
		}
	}

	const unknownFlags: string[] = [];
	for (const [name, value] of extensionFlagValues) {
		const flag = registeredFlags.get(name);
		if (!flag) {
			unknownFlags.push(name);
			continue;
		}
		if (flag.type === "boolean") {
			extensionsResult.runtime.flagValues.set(name, true);
			continue;
		}
		if (typeof value === "string") {
			extensionsResult.runtime.flagValues.set(name, value);
			continue;
		}
		diagnostics.push({
			type: "error",
			message: `Extension flag "--${name}" requires a value`,
		});
	}

	if (unknownFlags.length > 0) {
		diagnostics.push({
			type: "error",
			message: `Unknown option${unknownFlags.length === 1 ? "" : "s"}: ${unknownFlags.map((name) => `--${name}`).join(", ")}`,
		});
	}

	return diagnostics;
}

export async function createDefaultAgentSessionServices(
	options: CreateDefaultAgentSessionOptions,
): Promise<DefaultAgentSessionServices> {
	const agentDir = options.agentDir ?? getAgentDir();
	const authStorage = options.authStorage ?? createDefaultAuthStorage(join(agentDir, "auth.json"));
	const settingsManager = options.settingsManager ?? createDefaultSettingsManager(options.cwd, agentDir);
	const modelRegistry =
		options.modelRegistry ?? createDefaultModelRegistry(authStorage, join(agentDir, "models.json"));
	const sessionManager =
		options.sessionManager ?? SessionManager.create(options.cwd, getDefaultSessionDir(options.cwd, agentDir));
	const resourceLoader =
		options.resourceLoader ??
		new DefaultResourceLoader({
			...(options.resourceLoaderOptions ?? {}),
			cwd: options.cwd,
			agentDir,
			settingsManager,
		});
	await resourceLoader.reload();
	const diagnostics = applyExtensionFlagValues(resourceLoader, options.extensionFlagValues);
	const extensionsResult = resourceLoader.getExtensions();
	for (const { name, config, extensionPath } of extensionsResult.runtime.pendingProviderRegistrations) {
		try {
			modelRegistry.registerProvider(name, config);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			diagnostics.push({
				type: "error",
				message: `Extension "${extensionPath}" error: ${message}`,
			});
		}
	}
	extensionsResult.runtime.pendingProviderRegistrations = [];

	return {
		cwd: options.cwd,
		agentDir,
		authStorage,
		settingsManager,
		modelRegistry,
		resourceLoader,
		sessionManager,
		diagnostics,
	};
}

export async function createDefaultAgentSession(
	options: CreateDefaultAgentSessionOptions,
): Promise<CreateAgentSessionResult> {
	const services = await createDefaultAgentSessionServices(options);

	return createAgentSession({
		...options,
		workspace: {
			label: options.cwd,
			rootPath: options.cwd,
		},
		authStorage: services.authStorage,
		settingsManager: services.settingsManager,
		modelRegistry: services.modelRegistry,
		resourceLoader: services.resourceLoader,
		sessionManager: services.sessionManager,
		toolProvider: options.toolProvider ?? new DefaultToolProvider(),
		bashExecutor: options.bashExecutor ?? new DefaultBashExecutor(),
	});
}
