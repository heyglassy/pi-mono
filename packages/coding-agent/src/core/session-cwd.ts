import { existsSync } from "node:fs";
import type { SessionRef } from "./session-manager.js";

export interface SessionCwdIssue {
	sessionRef?: SessionRef;
	sessionCwd: string;
	fallbackCwd: string;
}

interface SessionCwdSource {
	getCwd(): string;
	getStoredCwd(): string | undefined;
	getSessionRef(): SessionRef | undefined;
}

export function getMissingSessionCwdIssue(
	sessionManager: SessionCwdSource,
	fallbackCwd: string,
): SessionCwdIssue | undefined {
	const sessionRef = sessionManager.getSessionRef();
	const storedCwd = sessionManager.getStoredCwd();
	if (!sessionRef || !storedCwd) {
		return undefined;
	}

	// If the effective cwd differs from the stored cwd, the caller explicitly
	// overrode the stored value and we should not block runtime creation.
	if (sessionManager.getCwd() !== storedCwd) {
		return undefined;
	}

	if (existsSync(storedCwd)) {
		return undefined;
	}

	return {
		sessionRef,
		sessionCwd: storedCwd,
		fallbackCwd,
	};
}

export function formatMissingSessionCwdError(issue: SessionCwdIssue): string {
	const sessionRef = issue.sessionRef ? `\nSession ref: ${issue.sessionRef}` : "";
	return `Stored session working directory does not exist: ${issue.sessionCwd}${sessionRef}\nCurrent working directory: ${issue.fallbackCwd}`;
}

export function formatMissingSessionCwdPrompt(issue: SessionCwdIssue): string {
	return `cwd from session file does not exist\n${issue.sessionCwd}\n\ncontinue in current cwd\n${issue.fallbackCwd}`;
}

export class MissingSessionCwdError extends Error {
	readonly issue: SessionCwdIssue;

	constructor(issue: SessionCwdIssue) {
		super(formatMissingSessionCwdError(issue));
		this.name = "MissingSessionCwdError";
		this.issue = issue;
	}
}

export function assertSessionCwdExists(sessionManager: SessionCwdSource, fallbackCwd: string): void {
	const issue = getMissingSessionCwdIssue(sessionManager, fallbackCwd);
	if (issue) {
		throw new MissingSessionCwdError(issue);
	}
}
