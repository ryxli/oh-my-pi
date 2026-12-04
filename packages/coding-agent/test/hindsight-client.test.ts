import { afterEach, expect, it, vi } from "bun:test";
import { HindsightApi } from "@oh-my-pi/pi-coding-agent/hindsight/client";
import { asGlobalFetch } from "./helpers/fetch-mock";

const client = () => new HindsightApi({ baseUrl: "http://hindsight.local" });
afterEach(() => vi.restoreAllMocks());

it.each([
	["Date", new Date(2026, 5, 12, 19, 17, 0), expect.stringMatching(/^2026-06-12T19:17:00[+-]\d{2}:\d{2}$/)],
	["string", "2026-06-12T19:17:00+08:00", "2026-06-12T19:17:00+08:00"],
] as const)("writes the expected timestamp on the retain wire for a %s", async (_case, timestamp, expected) => {
	const request = vi.spyOn(globalThis, "fetch").mockImplementation(asGlobalFetch(() => Response.json({})));
	await client().retain("omp", "evening memory", { timestamp });
	expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toMatchObject({ items: [{ timestamp: expected }] });
});

it.each([
	[true, 2500, [0, 1000, 2000]],
	[false, 2000, [0, 1000, 2000]],
] as const)(
	"reads every mental model and stops with or without a reported total (%s)",
	async (reportTotal, count, expectedOffsets) => {
		const offsets: number[] = [];
		const models = Array.from({ length: count }, (_, i) => ({ id: `m${i}`, bank_id: "shared", name: `Model ${i}` }));
		vi.spyOn(globalThis, "fetch").mockImplementation(
			asGlobalFetch(input => {
				const query = new URL(String(input)).searchParams;
				const limit = Number(query.get("limit") ?? 100);
				const offset = Number(query.get("offset") ?? 0);
				offsets.push(offset);
				const items = models.slice(offset, offset + limit);
				return Response.json(reportTotal ? { items, total: count, limit, offset } : { items });
			}),
		);

		const result = await client().listMentalModels("shared", { detail: "metadata" });
		expect(result.total).toBe(count);
		expect(result.items.map(model => model.id)).toEqual(models.map(model => model.id));
		expect(offsets).toEqual([...expectedOffsets]);
	},
);

it.each(["retain", "retainBatch"] as const)("redacts every text field sent through %s", async method => {
	const request = vi.spyOn(globalThis, "fetch").mockImplementation(asGlobalFetch(() => Response.json({})));
	const token = `ghp_${"a".repeat(30)}`;
	const item = {
		content: `Credential ${token}`,
		context: `Context ${token}`,
		metadata: { credential: token, session_id: "session-1" },
	};

	if (method === "retain") {
		await client().retain("omp", item.content, item);
	} else {
		await client().retainBatch("omp", [item, { content: "clean report" }]);
	}

	expect(request).toHaveBeenCalledTimes(1);
	const body = String(request.mock.calls[0]?.[1]?.body);
	expect(JSON.parse(body)).toMatchObject({
		items: [
			{
				content: "Credential [REDACTED]",
				context: "Context [REDACTED]",
				metadata: { credential: "[REDACTED]", session_id: "session-1" },
			},
			...(method === "retainBatch" ? [{ content: "clean report" }] : []),
		],
	});
	expect(body).not.toContain(token);
	expect(item.metadata.credential).toBe(token);
});

it("sends the reranker floor only when requested", async () => {
	const request = vi
		.spyOn(globalThis, "fetch")
		.mockImplementation(asGlobalFetch(() => Response.json({ results: [] })));
	await client().recall("omp", "automatic query", { minScores: { reranker: 0.3 } });
	await client().recall("omp", "explicit query");
	expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toMatchObject({ min_scores: { reranker: 0.3 } });
	expect(JSON.parse(String(request.mock.calls[1]?.[1]?.body))).not.toHaveProperty("min_scores");
});
