import { type } from "@oh-my-pi/omptype";
import type { StatsMemoryProvider } from "@oh-my-pi/omp-stats";
import type {
	MemoryDetailResponse,
	MemoryFactType,
	MemoryGraphEdge,
	MemoryGraphEntity,
	MemoryGraphFact,
	MemoryGraphResponse,
	MemoryRecentResponse,
	MemoryRecord,
	MemorySearchResponse,
} from "@oh-my-pi/omp-stats/shared-types";
import type { Settings } from "../config/settings";
import { redactMemorySecrets } from "../memory-backend/redact";
import { computeBankScope } from "./bank";
import { createHindsightClient } from "./client";
import { isHindsightConfigured, loadHindsightConfig } from "./config";
import { lastMessageTimestamp } from "./content";

/** Newest units drawn; the canvas stays interactive well past this, the JSON stays a few MB. */
const MEMORY_GRAPH_LIMIT = 6000;
const PAGE_SIZE = 1000;
const RECENT_LIMIT = 30;
const PREVIEW_CHARS = 500;
const RELATED_LIMIT = 12;
const RELATED_MAX_TOKENS = 1024;
/** Recall token budget for a page search: ~50 memories, about 1.5 s on the local reranker. */
const SEARCH_MAX_TOKENS = 4096;

const MemoryUnitPage = type({
	items: type({
		id: "string",
		text: "string",
		mentioned_at: "string | null",
		fact_type: "string | null",
		entities: "string",
		tags: "string[]",
		proof_count: "number",
		state: "string",
		"document_id?": "string | null",
		"chunk_id?": "string | null",
		"source_memory_ids?": "string[] | null",
	}).array(),
	total: "number",
});

const RecallHit = type({
	id: "string",
	text: "string",
	"type?": "string | null",
	"mentioned_at?": "string | null",
});
const RecallPage = type({ results: RecallHit.array() });
const SelectedUnit = RecallHit.and({
	"state?": "string",
	"document_id?": "string | null",
	"chunk_id?": "string | null",
	"source_memories?": RecallHit.array().or("null"),
});
const SourceChunk = type({ bank_id: "string", document_id: "string", chunk_text: "string" });

const FACT_TYPES: readonly MemoryFactType[] = ["world", "experience", "observation"];

function factTypeOf(raw: string | null | undefined): MemoryFactType {
	return FACT_TYPES.find(candidate => candidate === raw) ?? "world";
}

/** Normalized to toISOString form so the page can order times as plain strings; unparseable is unknown. */
function isoTime(value: string | null | undefined): string | null {
	if (!value) return null;
	const time = Date.parse(value);
	return Number.isNaN(time) ? null : new Date(time).toISOString();
}

function preview(hit: typeof RecallHit.infer): MemoryRecord {
	return {
		id: hit.id,
		factType: factTypeOf(hit.type),
		text: redactMemorySecrets(hit.text).slice(0, PREVIEW_CHARS),
		learnedAt: isoTime(hit.mentioned_at),
	};
}

function openBank(settings: Settings) {
	const config = loadHindsightConfig(settings);
	if (!isHindsightConfigured(config)) return null;
	const { bankId } = computeBankScope(config, settings.getCwd());
	return { bankId, client: createHindsightClient(config) };
}

/** Stats Memory page source over the Hindsight bank the loaded settings select. */
export function hindsightStatsMemory(loadSettings: () => Promise<Settings>): StatsMemoryProvider {
	return {
		recent: async () => readHindsightRecentMemory(await loadSettings()),
		detail: async id => readHindsightMemoryDetail(await loadSettings(), id),
		graph: async () => readHindsightMemoryGraph(await loadSettings()),
		search: async (query, relatedTo) => searchHindsightMemory(await loadSettings(), query, relatedTo),
	};
}

/** A single newest-first page; previews need no provenance or graph data. */
async function readHindsightRecentMemory(settings: Settings): Promise<MemoryRecentResponse> {
	const bank = openBank(settings);
	if (!bank) return { bankId: null, records: [] };
	const { bankId, client } = bank;
	const page = MemoryUnitPage.pick("items").assert(
		await client.listMemories(bankId, { limit: RECENT_LIMIT, offset: 0, includeTotal: false }),
	);
	return {
		bankId,
		records: page.items
			.slice(0, RECENT_LIMIT)
			.filter(unit => unit.state === "valid")
			.map(unit => preview({ ...unit, type: unit.fact_type })),
	};
}

/** At most one point read for the memory and one for its source chunk. */
async function readHindsightMemoryDetail(settings: Settings, id: string): Promise<MemoryDetailResponse | null> {
	const bank = openBank(settings);
	if (!bank) return null;
	const { bankId, client } = bank;
	const raw = await client.getMemory(bankId, id);
	if (!raw) return null;
	const unit = SelectedUnit.assert(raw);
	if (unit.state === "invalidated") return null;
	let excerpt: string | null = null;
	let messageAt: string | null = null;
	if (unit.document_id && unit.chunk_id) {
		const chunk = SourceChunk(await client.getChunk(unit.chunk_id));
		if (!(chunk instanceof type.errors) && chunk.bank_id === bankId && chunk.document_id === unit.document_id) {
			excerpt = redactMemorySecrets(chunk.chunk_text).slice(0, 1200);
			messageAt = isoTime(lastMessageTimestamp(chunk.chunk_text));
		}
	}
	return {
		record: { ...preview(unit), text: redactMemorySecrets(unit.text) },
		source: unit.document_id ? { documentId: redactMemorySecrets(unit.document_id), excerpt, messageAt } : null,
		sourceMemories: (unit.source_memories ?? []).slice(0, RELATED_LIMIT).map(preview),
	};
}

/**
 * Projects the session's Hindsight bank into the stats Memory page: memory units,
 * the entities they mention, and observation provenance. Unconfigured Hindsight
 * yields an empty graph rather than an error, so the page can explain setup.
 */
export async function readHindsightMemoryGraph(settings: Settings): Promise<MemoryGraphResponse> {
	const bank = openBank(settings);
	if (!bank) return { bankId: null, totalMemories: 0, limit: 0, nodes: [], edges: [] };
	const { bankId, client } = bank;

	const units: (typeof MemoryUnitPage.infer)["items"] = [];
	let totalMemories = 0;
	for (let offset = 0; offset < MEMORY_GRAPH_LIMIT; offset += PAGE_SIZE) {
		const page = MemoryUnitPage.assert(await client.listMemories(bankId, { limit: PAGE_SIZE, offset }));
		totalMemories = page.total;
		units.push(...page.items.filter(unit => unit.state === "valid"));
		if (page.items.length < PAGE_SIZE) break;
	}

	const facts: MemoryGraphFact[] = [];
	const sources = new Map<string, string[]>();
	const mentions = new Map<string, MemoryGraphEntity>();
	const edges: MemoryGraphEdge[] = [];
	for (const unit of units) {
		facts.push({
			type: "fact",
			id: unit.id,
			factType: factTypeOf(unit.fact_type),
			text: redactMemorySecrets(unit.text),
			learnedAt: isoTime(unit.mentioned_at),
			tags: unit.tags.map(redactMemorySecrets),
			proofCount: unit.proof_count,
		});
		if (unit.source_memory_ids?.length) sources.set(unit.id, unit.source_memory_ids);
		for (const raw of unit.entities.split(",")) {
			const name = redactMemorySecrets(raw.trim());
			if (!name) continue;
			const id = `entity:${name.toLowerCase()}`;
			const entity = mentions.get(id) ?? { type: "entity", id, name, mentions: 0 };
			entity.mentions++;
			mentions.set(id, entity);
			edges.push({ source: unit.id, target: id, type: "mentions" });
		}
	}
	const factById = new Map(facts.map(fact => [fact.id, fact]));
	for (const [observationId, factIds] of sources) {
		// An observation has no source chunk; it is as recent as the newest loaded fact it consolidates.
		let newest: string | null = null;
		for (const factId of factIds) {
			const source = factById.get(factId);
			if (!source) continue;
			edges.push({ source: observationId, target: factId, type: "derived-from" });
			if (source.learnedAt && (newest === null || source.learnedAt > newest)) newest = source.learnedAt;
		}
		const observation = factById.get(observationId);
		if (observation && newest) observation.learnedAt = newest;
	}
	return {
		bankId,
		totalMemories,
		limit: MEMORY_GRAPH_LIMIT,
		nodes: [...facts, ...mentions.values()],
		edges,
	};
}

/** Ranked recall over the whole bank, with a smaller budget for a selected memory's neighborhood. */
export async function searchHindsightMemory(
	settings: Settings,
	query: string,
	relatedTo?: string,
): Promise<MemorySearchResponse> {
	const bank = openBank(settings);
	if (!bank) return { results: [] };
	const { bankId, client } = bank;
	const recalled = RecallPage.assert(
		await client.recall(
			bankId,
			query,
			relatedTo ? { maxTokens: RELATED_MAX_TOKENS, budget: "low" } : { maxTokens: SEARCH_MAX_TOKENS },
		),
	);
	const hits = relatedTo
		? recalled.results.filter(hit => hit.id !== relatedTo).slice(0, RELATED_LIMIT)
		: recalled.results;
	return { results: hits.map(preview) };
}
