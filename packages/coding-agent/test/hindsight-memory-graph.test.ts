import { afterEach, describe, expect, it } from "bun:test";
import { Settings } from "../src/config/settings";
import { hindsightStatsMemory, readHindsightMemoryGraph, searchHindsightMemory } from "../src/hindsight/memory-graph";

const servers: { stop: (force?: boolean) => void }[] = [];
afterEach(() => {
	for (const server of servers.splice(0)) server.stop(true);
});

function unit(id: string, overrides: Record<string, unknown> = {}) {
	return {
		id,
		text: `fact ${id}`,
		mentioned_at: "2026-10-23T00:00:00Z",
		fact_type: "world",
		entities: "",
		tags: ["project:firstmate"],
		proof_count: 1,
		state: "valid",
		source_memory_ids: null,
		...overrides,
	};
}

describe("readHindsightMemoryGraph", () => {
	it("projects valid units, merges entity spellings, and links observations to loaded sources", async () => {
		const secret = `ghp_${"a".repeat(36)}`;
		const requests: string[] = [];
		const server = Bun.serve({
			port: 0,
			fetch(request) {
				const url = new URL(request.url);
				requests.push(`${url.pathname}?offset=${url.searchParams.get("offset")}`);
				return Response.json({
					items: [
						unit("a", { entities: "cluster-a, Slurm", document_id: "session-1", chunk_id: "c0" }),
						unit("b", { entities: "CLUSTER-A", fact_type: "experience" }),
						unit("gone", { entities: "cluster-a", state: "invalidated" }),
						unit("obs", {
							fact_type: "observation",
							entities: secret,
							proof_count: 2,
							source_memory_ids: ["a", "not-loaded"],
						}),
					],
					total: 4,
				});
			},
		});
		servers.push(server);
		const settings = Settings.isolated({
			"hindsight.apiUrl": `http://127.0.0.1:${server.port}`,
			"hindsight.scoping": "global",
		});

		const graph = await readHindsightMemoryGraph(settings);

		expect(requests).toEqual(["/v1/default/banks/omp/memories/list?offset=0"]);
		expect(graph.bankId).toBe("omp");
		expect(graph.totalMemories).toBe(4);
		const facts = graph.nodes.filter(node => node.type === "fact");
		expect(facts.map(fact => [fact.id, fact.type === "fact" && fact.factType])).toEqual([
			["a", "world"],
			["b", "experience"],
			["obs", "observation"],
		]);
		const entities = graph.nodes.filter(node => node.type === "entity");
		expect(entities.find(entity => entity.id === "entity:cluster-a")).toEqual({
			type: "entity",
			id: "entity:cluster-a",
			name: "cluster-a",
			mentions: 2,
		});
		expect(JSON.stringify(graph)).not.toContain(secret);
		expect(graph.edges.filter(edge => edge.type === "derived-from")).toEqual([
			{ source: "obs", target: "a", type: "derived-from" },
		]);
	});

	it("returns an empty graph when Hindsight is not configured", async () => {
		const graph = await readHindsightMemoryGraph(Settings.isolated({ "hindsight.apiUrl": "" }));
		expect(graph).toEqual({ bankId: null, totalMemories: 0, limit: 0, nodes: [], edges: [] });
	});
});

describe("stats memory browser", () => {
	it("loads one bounded recent page without fetching source chunks, even when every fact has a chunk", async () => {
		const requests: string[] = [];
		const server = Bun.serve({
			port: 0,
			fetch(request) {
				const url = new URL(request.url);
				requests.push(url.pathname + url.search);
				if (!url.pathname.endsWith("/memories/list")) return new Response(null, { status: 404 });
				return Response.json({
					// Deliberately send more than the requested limit.
					items: Array.from({ length: 65 }, (_, index) =>
						unit(`recent-${index}`, {
							text: "x".repeat(800),
							document_id: `session-${index}`,
							chunk_id: `chunk-${index}`,
							state: index === 2 ? "invalidated" : "valid",
						}),
					),
				});
			},
		});
		servers.push(server);
		const settings = Settings.isolated({ "hindsight.apiUrl": server.url.origin, "hindsight.scoping": "global" });
		const response = await hindsightStatsMemory(async () => settings).recent();

		expect(requests).toEqual(["/v1/default/banks/omp/memories/list?limit=30&offset=0&include_total=false"]);
		expect(response.bankId).toBe("omp");
		expect(response.records).toHaveLength(29);
		expect(response.records.map(record => record.id)).not.toContain("recent-2");
		expect(response.records.at(-1)?.id).toBe("recent-29");
		expect(response.records[0]).toEqual({
			id: "recent-0",
			factType: "world",
			learnedAt: "2026-10-23T00:00:00.000Z",
			text: "x".repeat(500),
		});
	});

	it("loads only the selected hit and its one source chunk, with a redacted excerpt and source timestamp", async () => {
		const requests: string[] = [];
		const secret = `ghp_${"c".repeat(36)}`;
		const server = Bun.serve({
			port: 0,
			fetch(request) {
				const { pathname } = new URL(request.url);
				requests.push(pathname);
				switch (pathname) {
					case "/v1/default/banks/omp/memories/old-hit":
						return Response.json({
							id: "old-hit",
							type: "experience",
							text: `text ${secret}`,
							mentioned_at: "2026-10-14T09:00:00Z",
							document_id: "session-old",
							chunk_id: "c0",
						});
					case "/v1/default/chunks/c0":
						return Response.json({
							bank_id: "omp",
							document_id: "session-old",
							chunk_text: `[role: user]\n[timestamp: 2026-10-14T10:00:00.000Z]\n${secret}\n[user:end]`,
						});
					default:
						return new Response(null, { status: 404 });
				}
			},
		});
		servers.push(server);
		const settings = Settings.isolated({ "hindsight.apiUrl": server.url.origin, "hindsight.scoping": "global" });
		const response = await hindsightStatsMemory(async () => settings).detail("old-hit");

		expect(requests).toEqual(["/v1/default/banks/omp/memories/old-hit", "/v1/default/chunks/c0"]);
		expect(response).toEqual({
			record: {
				id: "old-hit",
				factType: "experience",
				text: "text [REDACTED]",
				learnedAt: "2026-10-14T09:00:00.000Z",
			},
			source: {
				documentId: "session-old",
				excerpt: expect.stringContaining("[REDACTED]"),
				messageAt: "2026-10-14T10:00:00.000Z",
			},
			sourceMemories: [],
		});
		expect(JSON.stringify(response)).not.toContain(secret);
	});

	it("keeps record and document metadata when the chunk endpoint is unavailable", async () => {
		const server = Bun.serve({
			port: 0,
			fetch(request) {
				if (new URL(request.url).pathname.endsWith("/memories/hit")) {
					return Response.json({
						id: "hit",
						type: "world",
						text: "A fact",
						document_id: "session-1",
						chunk_id: "c0",
					});
				}
				return new Response(null, { status: 404 });
			},
		});
		servers.push(server);
		const settings = Settings.isolated({ "hindsight.apiUrl": server.url.origin, "hindsight.scoping": "global" });
		const provider = hindsightStatsMemory(async () => settings);
		expect((await provider.detail("hit"))?.source).toEqual({
			documentId: "session-1",
			excerpt: null,
			messageAt: null,
		});
		expect(await provider.detail("gone")).toBeNull();
	});

	it("bounds an on-demand neighborhood to one low-budget recall and twelve other hits", async () => {
		const requests: { path: string; body: unknown }[] = [];
		const server = Bun.serve({
			port: 0,
			async fetch(request) {
				const path = new URL(request.url).pathname;
				requests.push({ path, body: request.method === "POST" ? await request.json() : null });
				if (!path.endsWith("/memories/recall")) return new Response(null, { status: 404 });
				return Response.json({
					results: ["selected", ...Array.from({ length: 30 }, (_, index) => `neighbor-${index}`)].map(id => ({
						id,
						text: id,
						document_id: `session-${id}`,
						chunk_id: `chunk-${id}`,
					})),
				});
			},
		});
		servers.push(server);
		const settings = Settings.isolated({ "hindsight.apiUrl": server.url.origin, "hindsight.scoping": "global" });
		const { results } = await hindsightStatsMemory(async () => settings).search("related to this fact", "selected");

		expect(requests).toEqual([
			{
				path: "/v1/default/banks/omp/memories/recall",
				body: expect.objectContaining({ query: "related to this fact", budget: "low", max_tokens: 1024 }),
			},
		]);
		expect(results.map(hit => hit.id)).toEqual(Array.from({ length: 12 }, (_, index) => `neighbor-${index}`));
	});
});

describe("searchHindsightMemory", () => {
	it("recalls over the whole bank without fetching chunks and returns redacted hits in rank order", async () => {
		const secret = `ghp_${"b".repeat(36)}`;
		const queries: unknown[] = [];
		const server = Bun.serve({
			port: 0,
			async fetch(request) {
				queries.push({
					path: new URL(request.url).pathname,
					body: request.method === "POST" ? await request.json() : null,
				});
				return Response.json({
					results: [
						{
							id: "r1",
							text: `token ${secret}`,
							type: "experience",
							mentioned_at: "2026-10-22T00:00:00Z",
							document_id: "doc-a",
							chunk_id: "chunk-a",
						},
						{ id: "r2", text: "plain", type: "mystery", document_id: "doc-b", chunk_id: "chunk-b" },
					],
				});
			},
		});
		servers.push(server);
		const settings = Settings.isolated({
			"hindsight.apiUrl": `http://127.0.0.1:${server.port}`,
			"hindsight.scoping": "global",
		});

		const response = await searchHindsightMemory(settings, "cluster-a reservations");

		expect(queries).toEqual([
			{
				path: "/v1/default/banks/omp/memories/recall",
				body: expect.objectContaining({ query: "cluster-a reservations", budget: "mid", max_tokens: 4096 }),
			},
		]);
		expect(response.results.map(hit => [hit.id, hit.factType, hit.learnedAt])).toEqual([
			["r1", "experience", "2026-10-22T00:00:00.000Z"],
			["r2", "world", null],
		]);
		expect(JSON.stringify(response)).not.toContain(secret);
	});
});
