import { join } from "node:path";
import { getAgentDir } from "../config.js";
import type { AuthStorage } from "../core/auth-storage.js";
import { ModelRegistry } from "../core/model-registry.js";

export function createDefaultModelRegistry(
	authStorage: AuthStorage,
	modelsJsonPath: string = join(getAgentDir(), "models.json"),
): ModelRegistry {
	return ModelRegistry.create(authStorage, modelsJsonPath);
}
