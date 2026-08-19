#!/usr/bin/env bun
import { createHash } from "node:crypto";
import { type RouteDecision, routeLine } from "../src/router";

export type EvaluationLabel = "command" | "intent";
export type EvaluationSplit = "train" | "dev" | "holdout";

export type EvaluationEntry = {
	id: string;
	line: string;
	label: EvaluationLabel;
	clusterId: string;
	headResolved: boolean;
	category?: string;
	source?: string;
};

export type Interval = {
	rate: number;
	lower: number;
	upper: number;
};

export function assignSplit(clusterId: string, seed: string): EvaluationSplit {
	const digest = createHash("sha256")
		.update(seed)
		.update("\0")
		.update(clusterId)
		.digest();
	const value = digest.readUInt32BE(0) / 0x1_0000_0000;
	if (value < 0.6) return "train";
	if (value < 0.8) return "dev";
	return "holdout";
}

export function operationalRoute(decision: RouteDecision): EvaluationLabel {
	return decision.kind === "intent" ? "intent" : "command";
}

export function wilson(successes: number, total: number): Interval {
	if (total === 0) return { rate: 0, lower: 0, upper: 0 };
	const z = 1.959963984540054;
	const rate = successes / total;
	const denominator = 1 + (z * z) / total;
	const center = (rate + (z * z) / (2 * total)) / denominator;
	const margin =
		(z / denominator) *
		Math.sqrt((rate * (1 - rate)) / total + (z * z) / (4 * total * total));
	return {
		rate,
		lower: Math.max(0, center - margin),
		upper: Math.min(1, center + margin),
	};
}

function percentile(sorted: number[], proportion: number) {
	if (sorted.length === 0) return 0;
	return sorted[Math.ceil(proportion * sorted.length) - 1] ?? 0;
}

export function evaluate(
	entries: EvaluationEntry[],
	rounds = 100,
	includeFailureDetails = false,
) {
	let falseCommands = 0;
	let falseRequests = 0;
	let requests = 0;
	let commands = 0;
	let rawAmbiguous = 0;
	let rawPassthrough = 0;
	const failures: Array<{
		id: string;
		line: string;
		expected: EvaluationLabel;
		actual: EvaluationLabel;
		raw: RouteDecision["kind"];
		reason: string;
	}> = [];
	const buckets = new Map<
		string,
		{
			total: number;
			requests: number;
			commands: number;
			errors: number;
			falseCommands: number;
			falseRequests: number;
		}
	>();
	const clusters = new Map<string, { total: number; correct: number }>();

	for (const entry of entries) {
		const decision = routeLine(entry.line, {
			resolves: () => entry.headResolved,
		});
		const actual = operationalRoute(decision);
		if (entry.label === "intent") requests++;
		else commands++;
		if (decision.kind === "ambiguous") rawAmbiguous++;
		if (decision.kind === "passthrough") rawPassthrough++;
		const falseCommand = entry.label === "intent" && actual === "command";
		const falseRequest = entry.label === "command" && actual === "intent";
		if (falseCommand) falseCommands++;
		if (falseRequest) falseRequests++;
		if (falseCommand || falseRequest) {
			failures.push({
				id: entry.id,
				line: entry.line,
				expected: entry.label,
				actual,
				raw: decision.kind,
				reason: decision.reason,
			});
		}
		const cluster = clusters.get(entry.clusterId) ?? { total: 0, correct: 0 };
		cluster.total++;
		if (!falseCommand && !falseRequest) cluster.correct++;
		clusters.set(entry.clusterId, cluster);
		for (const key of [
			`category:${entry.category ?? "unclassified"}`,
			`source:${entry.source ?? "unknown"}`,
		]) {
			const bucket = buckets.get(key) ?? {
				total: 0,
				requests: 0,
				commands: 0,
				errors: 0,
				falseCommands: 0,
				falseRequests: 0,
			};
			bucket.total++;
			if (entry.label === "intent") bucket.requests++;
			else bucket.commands++;
			if (falseCommand || falseRequest) bucket.errors++;
			if (falseCommand) bucket.falseCommands++;
			if (falseRequest) bucket.falseRequests++;
			buckets.set(key, bucket);
		}
	}

	for (let round = 0; round < 10; round++) {
		for (const entry of entries)
			routeLine(entry.line, { resolves: () => entry.headResolved });
	}
	const latencyMicroseconds: number[] = [];
	for (let round = 0; round < rounds; round++) {
		for (const entry of entries) {
			const started = Bun.nanoseconds();
			routeLine(entry.line, { resolves: () => entry.headResolved });
			latencyMicroseconds.push((Bun.nanoseconds() - started) / 1000);
		}
	}
	latencyMicroseconds.sort((left, right) => left - right);
	const completeClusters = [...clusters.values()].filter(
		(cluster) => cluster.correct === cluster.total,
	).length;
	const failureBuckets = new Map<string, number>();
	for (const failure of failures) {
		const key = `${failure.expected}->${failure.actual}:${failure.raw}:${failure.reason}`;
		failureBuckets.set(key, (failureBuckets.get(key) ?? 0) + 1);
	}

	return {
		counts: {
			total: entries.length,
			requests,
			commands,
			falseCommands,
			falseRequests,
			rawAmbiguous,
			rawPassthrough,
		},
		falseCommandRate: wilson(falseCommands, requests),
		falseRequestRate: wilson(falseRequests, commands),
		accuracy: wilson(
			entries.length - falseCommands - falseRequests,
			entries.length,
		),
		clusterAccuracy: wilson(completeClusters, clusters.size),
		buckets: Object.fromEntries(
			[...buckets.entries()].sort().map(([key, bucket]) => [
				key,
				{
					...bucket,
					falseCommandRate: wilson(bucket.falseCommands, bucket.requests),
					falseRequestRate: wilson(bucket.falseRequests, bucket.commands),
				},
			]),
		),
		failureSummary: Object.fromEntries([...failureBuckets.entries()].sort()),
		...(includeFailureDetails ? { failures } : {}),
		latencyMicroseconds: {
			samples: latencyMicroseconds.length,
			p50: percentile(latencyMicroseconds, 0.5),
			p95: percentile(latencyMicroseconds, 0.95),
			p99: percentile(latencyMicroseconds, 0.99),
		},
	};
}

export function parseJsonLines(
	text: string,
	allowCrossClusterDuplicates = false,
): EvaluationEntry[] {
	const entries = text
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean)
		.map((line, index) => {
			const value = JSON.parse(line) as Partial<EvaluationEntry>;
			if (
				typeof value.id !== "string" ||
				typeof value.line !== "string" ||
				(value.label !== "command" && value.label !== "intent") ||
				typeof value.clusterId !== "string" ||
				typeof value.headResolved !== "boolean"
			)
				throw new Error(`invalid evaluation entry on line ${index + 1}`);
			return value as EvaluationEntry;
		});
	const ids = new Set<string>();
	const lines = new Map<string, EvaluationEntry>();
	for (const entry of entries) {
		if (ids.has(entry.id))
			throw new Error(`duplicate evaluation id: ${entry.id}`);
		ids.add(entry.id);
		const normalized = entry.line
			.trim()
			.toLocaleLowerCase()
			.replace(/\s+/g, " ");
		const prior = lines.get(normalized);
		if (
			prior &&
			!allowCrossClusterDuplicates &&
			(prior.clusterId !== entry.clusterId || prior.label !== entry.label)
		)
			throw new Error(
				`duplicate normalized line across clusters or labels: ${prior.id}, ${entry.id}`,
			);
		lines.set(normalized, entry);
	}
	return entries;
}

async function main() {
	const path = Bun.argv[2];
	if (!path)
		throw new Error(
			"usage: bun run scripts/evaluate-router.ts DATA.jsonl [train|dev|holdout|all] [seed] [rounds] [aggregate|details]",
		);
	const requestedSplit = Bun.argv[3] ?? "holdout";
	if (!["train", "dev", "holdout", "all"].includes(requestedSplit))
		throw new Error(`invalid split: ${requestedSplit}`);
	const seed = Bun.argv[4] ?? "dwiw-router-v1";
	const rounds = Number.parseInt(Bun.argv[5] ?? "100", 10);
	if (!Number.isSafeInteger(rounds) || rounds < 1)
		throw new Error("rounds must be a positive integer");
	const reportMode = Bun.argv[6] ?? "aggregate";
	if (reportMode !== "aggregate" && reportMode !== "details")
		throw new Error(`invalid report mode: ${reportMode}`);
	const all = parseJsonLines(
		await Bun.file(path).text(),
		requestedSplit === "all",
	);
	const entries =
		requestedSplit === "all"
			? all
			: all.filter(
					(entry) => assignSplit(entry.clusterId, seed) === requestedSplit,
				);
	if (entries.length === 0)
		throw new Error(`no entries assigned to split: ${requestedSplit}`);
	process.stdout.write(
		`${JSON.stringify(
			{
				dataset: path,
				split: requestedSplit,
				seed,
				...evaluate(entries, rounds, reportMode === "details"),
			},
			null,
			2,
		)}\n`,
	);
}

if (import.meta.main) await main();
