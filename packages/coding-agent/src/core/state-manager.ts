import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { AgentState } from "@mariozechner/pi-agent-core";
import type { ImageContent, TextContent } from "@mariozechner/pi-ai";
import { type ExportOptions, exportSessionToHtml } from "./export-html/index.js";
import { assertSessionCwdExists } from "./session-cwd.js";
import {
	CURRENT_SESSION_VERSION,
	DefaultSessionManager,
	type SessionContext,
	type SessionEntry,
	type SessionInfo,
	type SessionListProgress,
	type SessionManager,
	type SessionTreeNode,
} from "./session-manager.js";

export interface SessionSnapshot {
	cwd: string;
	sessionDir: string;
	sessionFile: string | undefined;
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
	sessionDir: string;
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
	openSession(sessionPath: string, options?: OpenSessionOptions): SessionManager;
	listSessions(options: ListSessionsOptions): Promise<SessionInfo[]>;
	renameSession(sessionPath: string, name: string, options?: OpenSessionOptions): void;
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
	exportJsonl(session: SessionManager, outputPath?: string): string;
	exportHtml(session: SessionManager, state?: AgentState, options?: ExportOptions | string): Promise<string>;
	validateSessionCwd(session: Pick<SessionManager, "getCwd" | "getSessionFile">, fallbackCwd: string): void;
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
}): SessionSnapshot {
	return {
		cwd: session.sessionManager.getCwd(),
		sessionDir: session.sessionManager.getSessionDir(),
		sessionFile: session.sessionManager.getSessionFile(),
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

	openSession(sessionPath: string, options: OpenSessionOptions = {}): SessionManager {
		return DefaultSessionManager.open(sessionPath, options.sessionDir, options.cwdOverride);
	}

	async listSessions(options: ListSessionsOptions): Promise<SessionInfo[]> {
		if (options.scope === "all") {
			return DefaultSessionManager.listAll(options.onProgress);
		}
		return DefaultSessionManager.list(options.cwd, options.sessionDir, options.onProgress);
	}

	renameSession(sessionPath: string, name: string, options: OpenSessionOptions = {}): void {
		const targetPath = sessionPath.trim();
		const nextName = name.trim();
		if (!targetPath) {
			throw new Error("Session path cannot be empty");
		}
		if (!nextName) {
			throw new Error("Session name cannot be empty");
		}
		if (!existsSync(targetPath)) {
			throw new Error(`Session not found: ${targetPath}`);
		}
		const session = this.openSession(targetPath, options);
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
		const cwd = options.cwd ?? session.getCwd();
		if (session.isPersisted()) {
			const currentSessionFile = session.getSessionFile();
			if (!currentSessionFile) {
				throw new Error("Persisted session is missing a session file");
			}

			const sessionDir = options.sessionDir ?? session.getSessionDir();
			if (!targetLeafId) {
				const nextSession = this.createSession(cwd, sessionDir);
				nextSession.newSession({ parentSession: currentSessionFile });
				return { session: nextSession, cwd, selectedText };
			}

			const sourceSession = this.openSession(currentSessionFile, { sessionDir });
			const forkedSessionPath = sourceSession.createBranchedSession(targetLeafId);
			if (!forkedSessionPath) {
				throw new Error("Failed to create forked session");
			}
			const nextSession = this.openSession(forkedSessionPath, { sessionDir });
			return { session: nextSession, cwd: nextSession.getCwd(), selectedText };
		}

		if (!targetLeafId) {
			session.newSession({ parentSession: session.getSessionFile() });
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

	exportJsonl(session: SessionManager, outputPath?: string): string {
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
			cwd: session.getCwd(),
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

	validateSessionCwd(session: Pick<SessionManager, "getCwd" | "getSessionFile">, fallbackCwd: string): void {
		assertSessionCwdExists(session, fallbackCwd);
	}

	activateCwd(cwd: string): void {
		if (process.cwd() !== cwd) {
			process.chdir(cwd);
		}
	}
}
