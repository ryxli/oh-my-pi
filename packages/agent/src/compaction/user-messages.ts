/**
 * The user's own messages, carried verbatim through compaction, handoff, branch return, and scene cuts.
 *
 * The harness copies them from the session messages with their send times. A model never writes or
 * rewrites this block, so a summarizer's inference cannot pass as a user instruction.
 */

import type { AgentMessage } from "../types";

/** Per-message cap. 93% of typed messages in a 24.8k-message sample fit whole; longer ones are pasted logs or chat dumps. */
export const USER_MESSAGE_MAX_CHARS = 1000;
/** Head share of a truncated message; the rest keeps the tail, where a paste is usually followed by the actual ask. */
const USER_MESSAGE_HEAD_CHARS = 700;
/** Whole-block cap, about 4k tokens: roughly the 65 most recent typical messages, under 2% of a 200k-token window. */
export const USER_MESSAGES_MAX_CHARS = 16_000;

export interface CopiedUserMessage {
	/** Send time, ISO 8601 UTC to the minute, or "unknown". */
	at: string;
	/** Message text: truncated to the per-message cap, with block tags escaped. */
	text: string;
}

export interface CopiedUserMessages {
	/** Oldest first. */
	messages: CopiedUserMessage[];
	/** Older messages already dropped by the whole-block cap. */
	omitted: number;
}

const BLOCK_RE = /<user-messages>\n([\s\S]*?)<\/user-messages>/g;
const MESSAGE_RE = /<user-message at="([^"\n]*)">\n([\s\S]*?)\n<\/user-message>/g;
const OMITTED_RE = /^… (\d+) earlier user messages? omitted(?:\n|$)/;
const BLOCK_TAG_RE = /<\s*\/?\s*user-messages?\b/gi;
const MODEL_USER_TAG_RE = /\[USER\b[^\]\n]*\]/g;

/** Keep copied text and model text from opening, closing, or imitating the block. */
export function escapeUserMessageTags(text: string): string {
	return text.replace(BLOCK_TAG_RE, tag => `&lt;${tag.slice(1)}`);
}

function copyUserMessage(message: AgentMessage): CopiedUserMessage | undefined {
	// attribution "agent" marks prompts the harness or an agent generated in the user role.
	if (message.role !== "user" || message.attribution === "agent") return undefined;
	const full =
		typeof message.content === "string"
			? message.content
			: message.content
					.filter((part): part is { type: "text"; text: string } => part.type === "text")
					.map(part => part.text)
					.join("\n");
	if (!full.trim()) return undefined;
	let text = full;
	if (full.length > USER_MESSAGE_MAX_CHARS) {
		const tailChars = USER_MESSAGE_MAX_CHARS - USER_MESSAGE_HEAD_CHARS;
		const head = full.slice(0, USER_MESSAGE_HEAD_CHARS).toWellFormed();
		const tail = full.slice(-tailChars).toWellFormed();
		text = `${head}\n[… ${full.length - USER_MESSAGE_MAX_CHARS} characters omitted …]\n${tail}`;
	}
	const sentAt = new Date(message.timestamp);
	return {
		at: Number.isNaN(sentAt.getTime()) ? "unknown" : `${sentAt.toISOString().slice(0, 16)}Z`,
		text: escapeUserMessageTags(text),
	};
}

/** Read the harness-written blocks out of a summary, handoff document, or scene capsule. */
export function parseUserMessages(document: string): CopiedUserMessages {
	const parsed: CopiedUserMessages = { messages: [], omitted: 0 };
	for (const block of document.matchAll(BLOCK_RE)) {
		const omitted = OMITTED_RE.exec(block[1]);
		if (omitted) parsed.omitted += Number(omitted[1]);
		for (const message of block[1].matchAll(MESSAGE_RE)) {
			parsed.messages.push({ at: message[1], text: message[2] });
		}
	}
	return parsed;
}

function messageText(message: AgentMessage): string | undefined {
	if (message.role === "compactionSummary" || message.role === "branchSummary") return message.summary;
	if (message.role !== "custom") return undefined;
	if (typeof message.content === "string") return message.content;
	return message.content
		.filter((part): part is { type: "text"; text: string } => part.type === "text")
		.map(part => part.text)
		.join("\n");
}

/**
 * Copy every user message out of the messages about to leave the context, after the ones an
 * earlier pass already copied into `previousDocument` or into a summary or capsule among them.
 */
export function collectUserMessages(messages: AgentMessage[], previousDocument?: string): CopiedUserMessages {
	const collected: CopiedUserMessages = previousDocument
		? parseUserMessages(previousDocument)
		: { messages: [], omitted: 0 };
	const seen = new Set(collected.messages.map(message => `${message.at}\n${message.text}`));
	const add = (message: CopiedUserMessage): void => {
		const key = `${message.at}\n${message.text}`;
		if (seen.has(key)) return;
		seen.add(key);
		collected.messages.push(message);
	};
	for (const message of messages) {
		const copied = copyUserMessage(message);
		if (copied) {
			add(copied);
			continue;
		}
		const carrier = messageText(message);
		if (!carrier) continue;
		const carried = parseUserMessages(carrier);
		collected.omitted += carried.omitted;
		for (const earlier of carried.messages) add(earlier);
	}
	return collected;
}

/** The block text: newest messages within the whole-block cap, oldest dropped first and counted. */
export function renderUserMessages(copied: CopiedUserMessages): string {
	let firstKept = copied.messages.length;
	let usedChars = 0;
	while (firstKept > 0 && usedChars + copied.messages[firstKept - 1].text.length <= USER_MESSAGES_MAX_CHARS) {
		firstKept--;
		usedChars += copied.messages[firstKept].text.length;
	}
	const omitted = copied.omitted + firstKept;
	const kept = copied.messages.slice(firstKept);
	if (kept.length === 0 && omitted === 0) return "";
	const lines = ["<user-messages>"];
	if (omitted > 0) lines.push(`… ${omitted} earlier user message${omitted === 1 ? "" : "s"} omitted`);
	for (const message of kept) lines.push(`<user-message at="${message.at}">`, message.text, "</user-message>");
	lines.push("</user-messages>");
	return lines.join("\n");
}

/** A document with every user-message block removed, for a model that must not rewrite them. */
export function stripUserMessages(document: string): string {
	if (!document.includes("<user-messages>")) return document;
	return document.replace(BLOCK_RE, "").trimEnd();
}

/**
 * End `document` with the harness copy of the user's messages.
 * Any block or `[USER …]` tag already in the text is model-written or stale: blocks are removed,
 * leftover block tags escaped, and the tags demoted, so only copied text can speak for the user.
 */
export function upsertUserMessages(document: string, copied: CopiedUserMessages): string {
	const body = escapeUserMessageTags(stripUserMessages(document)).replace(MODEL_USER_TAG_RE, "[INFERRED]");
	const block = renderUserMessages(copied);
	if (!block) return body;
	return body ? `${body}\n\n${block}` : block;
}
