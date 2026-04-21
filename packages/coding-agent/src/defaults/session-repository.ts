import type { SessionInfo, SessionListProgress, SessionManager } from "../core/session-manager.js";
import { SessionManager as CoreSessionManager } from "../core/session-manager.js";

export interface DefaultSessionRepositoryOptions {
	cwd: string;
	sessionDir?: string;
}

export class DefaultSessionRepository {
	constructor(private options: DefaultSessionRepositoryOptions) {}

	create(): SessionManager {
		return CoreSessionManager.create(this.options.cwd, this.options.sessionDir);
	}

	open(path: string, cwdOverride?: string): SessionManager {
		return CoreSessionManager.open(path, this.options.sessionDir, cwdOverride);
	}

	continueRecent(): SessionManager {
		return CoreSessionManager.continueRecent(this.options.cwd, this.options.sessionDir);
	}

	forkFrom(sourcePath: string): SessionManager {
		return CoreSessionManager.forkFrom(sourcePath, this.options.cwd, this.options.sessionDir);
	}

	list(onProgress?: SessionListProgress): Promise<SessionInfo[]> {
		return CoreSessionManager.list(this.options.cwd, this.options.sessionDir, onProgress);
	}

	listAll(onProgress?: SessionListProgress): Promise<SessionInfo[]> {
		return CoreSessionManager.listAll(onProgress);
	}
}
