import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { AgentState } from "@mariozechner/pi-agent-core";
import type { ImageContent, TextContent } from "@mariozechner/pi-ai";
import { type ExportOptions, exportSessionToHtml } from "./export-html/index.js";
import { assertSessionCwdExists } from "./session-cwd.js";
import {
	CURRENT_SESSION_VERSION,
	DefaultSessionManager,
	type FilesystemSessionManager,
	type SessionContext,
	type SessionEntry,
	type SessionInfo,
	type SessionListProgress,
	type SessionManager,
	type SessionRef,
	type SessionTreeNode,
} from "./session-manager.js";

export interface SessionSnapshot {
	cwd: string;
	sessionDir?: string;
	sessionRef?: SessionRef;
	sessionId: string;
	sessionName: string | undefined;
	leafId: string | null;
	persisted: boolean;
	entries: SessionEntry[];
	tree: SessionTreeNode[];
	context: SessionContext;
}

export interface ListSessionsOptions {
	scope: "current" | "all";
	cwd: string;
	sessionDir?: string;
	onProgress?: SessionListProgress;
}

export interface OpenSessionOptions {
	sessionDir?: string;
	cwdOverride?: string;
}

export interface ForkSessionResult {
	session: SessionManager;
	cwd: string;
	selectedText?: string;
}

export interface ImportJsonlOptions {
	sessionDir: string;
	cwdOverride?: string;
}

export interface StateManager {
	createSession(cwd: string, sessionDir?: string): SessionManager;
	openSession(sessionRef: SessionRef, options?: OpenSessionOptions): SessionManager;
	listSessions(options: ListSessionsOptions): Promise<SessionInfo[]>;
	renameSession(sessionRef: SessionRef, name: string, options?: OpenSessionOptions): void;
	forkSession(
		session: SessionManager,
		entryId: string,
		options?: {
			cwd?: string;
			sessionDir?: string;
			position?: "before" | "at";
		},
	): ForkSessionResult;
	importJsonl(inputPath: string, options: ImportJsonlOptions): SessionManager;
	exportJsonl(session: SessionManager, cwd: string, outputPath?: string): string;
	exportHtml(session: SessionManager, state?: AgentState, options?: ExportOptions | string): Promise<string>;
	validateSessionCwd(
		session: Pick<FilesystemSessionManager, "getCwd" | "getStoredCwd" | "getSessionRef">,
		fallbackCwd: string,
	): void;
	getSessionDir(session: SessionManager): string | undefined;
	activateCwd(cwd: string): void;
}

export class SessionImportFileNotFoundError extends Error {
	readonly filePath: string;

	constructor(filePath: string) {
		super(`File not found: ${filePath}`);
		this.name = "SessionImportFileNotFoundError";
		this.filePath = filePath;
	}
}

function extractUserMessageText(content: string | (TextContent | ImageContent)[]): string {
	if (typeof content === "string") {
		return content;
	}

	return content
		.filter((part): part is TextContent => part.type === "text" && typeof part.text === "string")
		.map((part) => part.text)
		.join("");
}

export function buildSessionSnapshot(session: {
	sessionManager: SessionManager;
	sessionId: string;
	sessionName?: string;
	cwd: string;
	sessionDir?: string;
}): SessionSnapshot {
	return {
		cwd: session.cwd,
		sessionDir: session.sessionDir,
		sessionRef: session.sessionManager.getSessionRef(),
		sessionId: session.sessionId,
		sessionName: session.sessionName,
		leafId: session.sessionManager.getLeafId(),
		persisted: session.sessionManager.isPersisted(),
		entries: session.sessionManager.getEntries(),
		tree: session.sessionManager.getTree(),
		context: session.sessionManager.buildSessionContext(),
	};
}

export class DefaultStateManager implements StateManager {
	createSession(cwd: string, sessionDir?: string): SessionManager {
		return DefaultSessionManager.create(cwd, sessionDir);
	}

	openSession(sessionRef: SessionRef, options: OpenSessionOptions = {}): SessionManager {
		return DefaultSessionManager.open(sessionRef, options.sessionDir, options.cwdOverride);
	}

	async listSessions(options: ListSessionsOptions): Promise<SessionInfo[]> {
		if (options.scope === "all") {
			return DefaultSessionManager.listAll(options.onProgress);
		}
		return DefaultSessionManager.list(options.cwd, options.sessionDir, options.onProgress);
	}

	renameSession(sessionRef: SessionRef, name: string, options: OpenSessionOptions = {}): void {
		const targetRef = sessionRef.trim();
		const nextName = name.trim();
		if (!targetRef) {
			throw new Error("Session ref cannot be empty");
		}
		if (!nextName) {
			throw new Error("Session name cannot be empty");
		}
		if (!existsSync(targetRef)) {
			throw new Error(`Session not found: ${targetRef}`);
		}
		const session = this.openSession(targetRef, options);
		session.appendSessionInfo(nextName);
	}

	forkSession(
		session: SessionManager,
		entryId: string,
		options: {
			cwd?: string;
			sessionDir?: string;
			position?: "before" | "at";
		} = {},
	): ForkSessionResult {
		const selectedEntry = session.getEntry(entryId);
		if (!selectedEntry) {
			throw new Error("Invalid entry ID for forking");
		}

		const position = options.position ?? "before";
		if (position === "before" && (selectedEntry.type !== "message" || selectedEntry.message.role !== "user")) {
			throw new Error("Invalid entry ID for forking");
		}

		const selectedText =
			position === "before" && selectedEntry.type === "message" && selectedEntry.message.role === "user"
				? extractUserMessageText(selectedEntry.message.content)
				: undefined;
		const targetLeafId = position === "at" ? selectedEntry.id : selectedEntry.parentId;
		const cwd = options.cwd ?? process.cwd();

		if (session instanceof DefaultSessionManager) {
			const currentSessionRef = session.getSessionRef();
			if (!currentSessionRef) {
				throw new Error("Persisted session is missing a session ref");
			}

			const sessionDir = options.sessionDir ?? session.getSessionDir();
			if (!targetLeafId) {
				const nextSession = this.createSession(cwd, sessionDir);
				nextSession.newSession({ parentSessionRef: currentSessionRef });
				return { session: nextSession, cwd, selectedText };
			}

			const sourceSession = this.openSession(currentSessionRef, { sessionDir });
			if (!(sourceSession instanceof DefaultSessionManager)) {
				throw new Error("Expected DefaultSessionManager when opening a filesystem session");
			}
			const forkedSessionRef = sourceSession.createBranchedSession(targetLeafId);
			if (!forkedSessionRef) {
				throw new Error("Failed to create forked session");
			}
			const nextSession = this.openSession(forkedSessionRef, { sessionDir });
			return { session: nextSession, cwd, selectedText };
		}

		if (session.isPersisted()) {
			throw new Error("Persisted non-filesystem session managers require a custom StateManager");
		}

		if (!targetLeafId) {
			session.newSession({ parentSessionRef: session.getSessionRef() });
		} else {
			session.createBranchedSession(targetLeafId);
		}
		return { session, cwd, selectedText };
	}

	importJsonl(inputPath: string, options: ImportJsonlOptions): SessionManager {
		const resolvedPath = resolve(inputPath);
		if (!existsSync(resolvedPath)) {
			throw new SessionImportFileNotFoundError(resolvedPath);
		}

		const sessionDir = options.sessionDir;
		if (!existsSync(sessionDir)) {
			mkdirSync(sessionDir, { recursive: true });
		}

		const destinationPath = join(sessionDir, basename(resolvedPath));
		if (resolve(destinationPath) !== resolvedPath) {
			copyFileSync(resolvedPath, destinationPath);
		}

		return this.openSession(destinationPath, {
			sessionDir,
			cwdOverride: options.cwdOverride,
		});
	}

	exportJsonl(session: SessionManager, cwd: string, outputPath?: string): string {
		const filePath = resolve(outputPath ?? `session-${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`);
		const dir = dirname(filePath);
		if (!existsSync(dir)) {
			mkdirSync(dir, { recursive: true });
		}

		const header = {
			type: "session",
			version: CURRENT_SESSION_VERSION,
			id: session.getSessionId(),
			timestamp: new Date().toISOString(),
			parentSessionRef: session.getHeader()?.parentSessionRef,
			cwd,
		};

		const branchEntries = session.getBranch();
		const lines = [JSON.stringify(header)];
		let previousId: string | null = null;
		for (const entry of branchEntries) {
			lines.push(JSON.stringify({ ...entry, parentId: previousId }));
			previousId = entry.id;
		}

		writeFileSync(filePath, `${lines.join("\n")}\n`);
		return filePath;
	}

	exportHtml(session: SessionManager, state?: AgentState, options?: ExportOptions | string): Promise<string> {
		return exportSessionToHtml(session, state, options);
	}

	validateSessionCwd(
		session: Pick<FilesystemSessionManager, "getCwd" | "getStoredCwd" | "getSessionRef">,
		fallbackCwd: string,
	): void {
		assertSessionCwdExists(session, fallbackCwd);
	}

	getSessionDir(session: SessionManager): string | undefined {
		return session instanceof DefaultSessionManager ? session.getSessionDir() : undefined;
	}

	activateCwd(cwd: string): void {
		if (process.cwd() !== cwd) {
			process.chdir(cwd);
		}
	}
}
