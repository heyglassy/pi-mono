import { basename, join, resolve } from "node:path";
import type { AgentSession } from "./agent-session.js";
import type { AgentSessionRuntimeDiagnostic, AgentSessionServices } from "./agent-session-services.js";
import type { SessionShutdownEvent, SessionStartEvent } from "./extensions/index.js";
import { emitSessionShutdownEvent } from "./extensions/runner.js";
import type { CreateAgentSessionResult } from "./sdk.js";
import { DefaultSessionManager, getDefaultSessionDir, SessionManager, type SessionRef } from "./session-manager.js";
import { DefaultStateManager, type StateManager } from "./state-manager.js";

/**
 * Result returned by runtime creation.
 *
 * The caller gets the created session, its cwd-bound services, and all
 * diagnostics collected during setup.
 */
export interface CreateAgentSessionRuntimeResult extends CreateAgentSessionResult {
	services: AgentSessionServices;
	diagnostics: AgentSessionRuntimeDiagnostic[];
}

/**
 * Creates a full runtime for a target cwd and session manager.
 *
 * The factory closes over process-global fixed inputs, recreates cwd-bound
 * services for the effective cwd, resolves session options against those
 * services, and finally creates the AgentSession.
 */
export type CreateAgentSessionRuntimeFactory = (options: {
	cwd: string;
	agentDir: string;
	sessionManager: SessionManager;
	sessionStartEvent?: SessionStartEvent;
}) => Promise<CreateAgentSessionRuntimeResult>;

/**
 * Owns the current AgentSession plus its cwd-bound services.
 *
 * Session replacement methods tear down the current runtime first, then create
 * and apply the next runtime. If creation fails, the error is propagated to the
 * caller. The caller is responsible for user-facing error handling.
 */
export class AgentSessionRuntime {
	constructor(
		private _session: AgentSession,
		private _services: AgentSessionServices,
		private readonly createRuntime: CreateAgentSessionRuntimeFactory,
		private readonly _stateManager: StateManager,
		private _diagnostics: AgentSessionRuntimeDiagnostic[] = [],
		private _modelFallbackMessage?: string,
	) {}

	get services(): AgentSessionServices {
		return this._services;
	}

	get session(): AgentSession {
		return this._session;
	}

	get cwd(): string {
		return this._services.cwd;
	}

	get diagnostics(): readonly AgentSessionRuntimeDiagnostic[] {
		return this._diagnostics;
	}

	get modelFallbackMessage(): string | undefined {
		return this._modelFallbackMessage;
	}

	private async emitBeforeSwitch(
		reason: "new" | "resume",
		targetSessionRef?: SessionRef,
	): Promise<{ cancelled: boolean }> {
		const runner = this.session.extensionRunner;
		if (!runner.hasHandlers("session_before_switch")) {
			return { cancelled: false };
		}

		const result = await runner.emit({
			type: "session_before_switch",
			reason,
			targetSessionRef,
		});
		return { cancelled: result?.cancel === true };
	}

	private async emitBeforeFork(
		entryId: string,
		options: { position: "before" | "at" },
	): Promise<{ cancelled: boolean }> {
		const runner = this.session.extensionRunner;
		if (!runner.hasHandlers("session_before_fork")) {
			return { cancelled: false };
		}

		const result = await runner.emit({
			type: "session_before_fork",
			entryId,
			...options,
		});
		return { cancelled: result?.cancel === true };
	}

	private async teardownCurrent(reason: SessionShutdownEvent["reason"], targetSessionRef?: SessionRef): Promise<void> {
		await emitSessionShutdownEvent(this.session.extensionRunner, {
			type: "session_shutdown",
			reason,
			targetSessionRef,
		});
		this.session.dispose();
	}

	private resolveSessionDir(): string {
		return (
			this._stateManager.getSessionDir(this.session.sessionManager) ??
			getDefaultSessionDir(this.cwd, this.services.agentDir)
		);
	}

	private resolveSessionCwd(sessionManager: SessionManager, cwdOverride?: string): string {
		if (sessionManager instanceof DefaultSessionManager) {
			return sessionManager.getCwd();
		}
		return cwdOverride ?? this.cwd;
	}

	private validateSessionCwd(sessionManager: SessionManager): void {
		if (sessionManager instanceof DefaultSessionManager) {
			this._stateManager.validateSessionCwd(sessionManager, this.cwd);
		}
	}

	private async apply(result: CreateAgentSessionRuntimeResult): Promise<void> {
		this._session = result.session;
		this._services = result.services;
		this._diagnostics = result.diagnostics;
		this._modelFallbackMessage = result.modelFallbackMessage;
		this._stateManager.activateCwd(result.services.cwd);
	}

	async switchSession(sessionRef: SessionRef, cwdOverride?: string): Promise<{ cancelled: boolean }> {
		const beforeResult = await this.emitBeforeSwitch("resume", sessionRef);
		if (beforeResult.cancelled) {
			return beforeResult;
		}

		const previousSessionRef = this.session.sessionRef;
		const sessionManager = this._stateManager.openSession(sessionRef, { cwdOverride });
		this.validateSessionCwd(sessionManager);
		await this.teardownCurrent("resume", sessionManager.getSessionRef());
		await this.apply(
			await this.createRuntime({
				cwd: this.resolveSessionCwd(sessionManager, cwdOverride),
				agentDir: this.services.agentDir,
				sessionManager,
				sessionStartEvent: { type: "session_start", reason: "resume", previousSessionRef },
			}),
		);
		return { cancelled: false };
	}

	async newSession(options?: {
		parentSessionRef?: SessionRef;
		setup?: (sessionManager: SessionManager) => Promise<void>;
	}): Promise<{ cancelled: boolean }> {
		const beforeResult = await this.emitBeforeSwitch("new");
		if (beforeResult.cancelled) {
			return beforeResult;
		}

		const previousSessionRef = this.session.sessionRef;
		const sessionManager = this.session.sessionManager.isPersisted()
			? this._stateManager.createSession(this.cwd, this.resolveSessionDir())
			: SessionManager.inMemory();
		if (options?.parentSessionRef) {
			sessionManager.newSession({ parentSessionRef: options.parentSessionRef });
		}

		await this.teardownCurrent("new", sessionManager.getSessionRef());
		await this.apply(
			await this.createRuntime({
				cwd: this.cwd,
				agentDir: this.services.agentDir,
				sessionManager,
				sessionStartEvent: { type: "session_start", reason: "new", previousSessionRef },
			}),
		);
		if (options?.setup) {
			await options.setup(this.session.sessionManager);
			this.session.agent.state.messages = this.session.sessionManager.buildSessionContext().messages;
		}
		return { cancelled: false };
	}

	async fork(
		entryId: string,
		options?: { position?: "before" | "at" },
	): Promise<{ cancelled: boolean; selectedText?: string }> {
		const position = options?.position ?? "before";
		const beforeResult = await this.emitBeforeFork(entryId, { position });
		if (beforeResult.cancelled) {
			return { cancelled: true };
		}

		const previousSessionRef = this.session.sessionRef;
		const {
			session: sessionManager,
			cwd,
			selectedText,
		} = this._stateManager.forkSession(this.session.sessionManager, entryId, {
			cwd: this.cwd,
			sessionDir: this.resolveSessionDir(),
			position,
		});
		await this.teardownCurrent("fork", sessionManager.getSessionRef());
		await this.apply(
			await this.createRuntime({
				cwd,
				agentDir: this.services.agentDir,
				sessionManager,
				sessionStartEvent: { type: "session_start", reason: "fork", previousSessionRef },
			}),
		);
		return { cancelled: false, selectedText };
	}

	/**
	 * Import a session JSONL file and switch runtime state to the imported session.
	 *
	 * @returns `{ cancelled: true }` when cancelled by `session_before_switch`, otherwise `{ cancelled: false }`.
	 * @throws {SessionImportFileNotFoundError} When the input path does not exist.
	 * @throws {MissingSessionCwdError} When the imported session cwd cannot be resolved and no override is provided.
	 */
	async importFromJsonl(inputPath: string, cwdOverride?: string): Promise<{ cancelled: boolean }> {
		const sessionDir = this.resolveSessionDir();
		const destinationPath = join(sessionDir, basename(resolve(inputPath)));
		const beforeResult = await this.emitBeforeSwitch("resume", destinationPath);
		if (beforeResult.cancelled) {
			return beforeResult;
		}

		const previousSessionRef = this.session.sessionRef;
		const sessionManager = this._stateManager.importJsonl(inputPath, { sessionDir, cwdOverride });
		this.validateSessionCwd(sessionManager);
		await this.teardownCurrent("resume", sessionManager.getSessionRef());
		await this.apply(
			await this.createRuntime({
				cwd: this.resolveSessionCwd(sessionManager, cwdOverride),
				agentDir: this.services.agentDir,
				sessionManager,
				sessionStartEvent: { type: "session_start", reason: "resume", previousSessionRef },
			}),
		);
		return { cancelled: false };
	}

	async dispose(): Promise<void> {
		await emitSessionShutdownEvent(this.session.extensionRunner, {
			type: "session_shutdown",
			reason: "quit",
		});
		this.session.dispose();
	}
}

/**
 * Create the initial runtime from a runtime factory and initial session target.
 *
 * The same factory is stored on the returned AgentSessionRuntime and reused for
 * later /new, /resume, /fork, and import flows.
 */
export async function createAgentSessionRuntime(
	createRuntime: CreateAgentSessionRuntimeFactory,
	options: {
		cwd: string;
		agentDir: string;
		sessionManager: SessionManager;
		stateManager?: StateManager;
		sessionStartEvent?: SessionStartEvent;
	},
): Promise<AgentSessionRuntime> {
	const effectiveStateManager = options.stateManager ?? new DefaultStateManager();
	if (options.sessionManager instanceof DefaultSessionManager) {
		effectiveStateManager.validateSessionCwd(options.sessionManager, options.cwd);
	}
	effectiveStateManager.activateCwd(options.cwd);
	const result = await createRuntime(options);
	return new AgentSessionRuntime(
		result.session,
		result.services,
		createRuntime,
		result.services.stateManager ?? effectiveStateManager,
		result.diagnostics,
		result.modelFallbackMessage,
	);
}

export {
	type AgentSessionRuntimeDiagnostic,
	type AgentSessionServices,
	type CreateAgentSessionFromServicesOptions,
	type CreateAgentSessionServicesOptions,
	createAgentSessionFromServices,
	createAgentSessionServices,
} from "./agent-session-services.js";
export { SessionImportFileNotFoundError } from "./state-manager.js";
