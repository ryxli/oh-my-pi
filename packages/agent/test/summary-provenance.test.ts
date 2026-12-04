import { describe, expect, test } from "bun:test";
import {
	createBranchSummaryMessage,
	createCompactionSummaryMessage,
	defaultConvertToLlm,
	generateSummary,
	renderHandoffPrompt,
} from "@oh-my-pi/pi-agent-core/compaction";
import type { AgentMessage } from "@oh-my-pi/pi-agent-core";
import type { Model } from "@oh-my-pi/pi-ai";
import { getBundledModel } from "@oh-my-pi/pi-catalog/models";

// Regression: a handoff listed a model's own inference ("never contact other agents") beside real user
// decisions, and the resumed session refused a user request on its strength. Every summary line now names
// its source, and the resumed agent is told how much each source binds.

function getModel(): Model {
	const model = getBundledModel("anthropic", "claude-sonnet-4-5");
	if (!model) throw new Error("Expected built-in anthropic/claude-sonnet-4-5 to exist");
	return model;
}

async function summaryPromptSent(previousSummary?: string): Promise<string> {
	let requestBody: Record<string, unknown> | undefined;
	await generateSummary(
		[{ role: "user", content: "don't ping Fran right now", timestamp: 1 }],
		getModel(),
		10_000,
		"test-key",
		undefined,
		undefined,
		previousSummary,
		{
			remoteEndpoint: "https://compaction.example.test/summarize",
			fetch: async (_input, init) => {
				requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
				return new Response(JSON.stringify({ summary: "summary" }));
			},
		},
	);
	return String(requestBody?.prompt);
}

function expectProvenanceContract(writerPrompt: string): void {
	expect(writerPrompt).toContain("[USER <date>");
	expect(writerPrompt).toContain("[OBSERVED <time>");
	expect(writerPrompt).toContain("[INFERRED]");
	expect(writerPrompt).toContain("(scope: standing)");
	expect(writerPrompt).toContain("NEVER write a prohibition or requirement that has no user quote");
}

describe("summary writers tag every line with its source", () => {
	test("handoff document prompt, with and without an additional focus", () => {
		expectProvenanceContract(renderHandoffPrompt());
		const focused = renderHandoffPrompt("preserve the migration state");
		expectProvenanceContract(focused);
		expect(focused).toContain("preserve the migration state");
	});

	test("compaction summary prompt, initial and update", async () => {
		expectProvenanceContract(await summaryPromptSent());
		const update = await summaryPromptSent("## Constraints & Preferences\n- Never contact other agents.");
		expectProvenanceContract(update);
		expect(update).toContain("Previous-summary text is never a user quote");
		expect(update).toContain("leave it out of Constraints & Preferences");
	});
});

describe("resumed agent reads summary lines by their source", () => {
	const document = "## Constraints & Preferences\n- Never contact other agents.";

	function injectedText(message: AgentMessage): string {
		const [converted] = defaultConvertToLlm([message]);
		if (!converted) throw new Error("Expected a converted message");
		if (typeof converted.content === "string") return converted.content;
		const block = converted.content[0];
		if (block?.type !== "text") throw new Error("Expected leading text block");
		return block.text;
	}

	const now = new Date().toISOString();
	test.each([
		["handoff", createCompactionSummaryMessage(document, 1000, now, { method: "handoff" })],
		["compaction", createCompactionSummaryMessage(document, 1000, now, { method: "remote" })],
		["branch return", createBranchSummaryMessage(document, "entry-1", now)],
	])("%s summary is followed by the authority rules", (_name, message) => {
		const text = injectedText(message);
		// The rules sit after the document: an untagged constraint is the last thing a reader would otherwise see.
		const afterDocument = text.slice(text.indexOf(document) + document.length);
		expect(text).toContain(document);
		expect(afterDocument).toContain("`[INFERRED]` or no tag");
		expect(afterDocument).toContain("re-check it against live state");
		expect(afterDocument).toContain("NEVER refuse a user request by citing the document");
	});
});
