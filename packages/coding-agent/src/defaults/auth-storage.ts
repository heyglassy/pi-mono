import { join } from "node:path";
import { getAgentDir } from "../config.js";
import { AuthStorage, FileAuthStorageBackend } from "../core/auth-storage.js";

export function createDefaultAuthStorage(authPath: string = join(getAgentDir(), "auth.json")): AuthStorage {
	return AuthStorage.fromStorage(new FileAuthStorageBackend(authPath));
}
