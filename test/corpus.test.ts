import { expect, test } from "bun:test";
import { routeLine } from "../src/router";
import { CORPUS, RESOLVED } from "./corpus";

const table = { resolves: (token: string) => RESOLVED.has(token) };

const REGRESSION_MATCH_THRESHOLD = 0.99;

type Bucket = { total: number; hit: number; soft: number; miss: number };

test("corpus has enough labeled lines", () => {
	expect(CORPUS.length).toBeGreaterThanOrEqual(250);
});

test("router preserves the hand-authored regression corpus", () => {
	const buckets = new Map<string, Bucket>();
	const failures: string[] = [];
	let soft = 0;

	for (const entry of CORPUS) {
		const bucket = buckets.get(entry.category) ?? {
			total: 0,
			hit: 0,
			soft: 0,
			miss: 0,
		};
		bucket.total++;
		const actual = routeLine(entry.line, table);
		if (actual.kind === entry.expected) {
			bucket.hit++;
		} else {
			const isSoft = actual.kind === "ambiguous";
			if (isSoft) {
				soft++;
				bucket.soft++;
			} else {
				bucket.miss++;
			}
			failures.push(
				`${isSoft ? "soft" : "hard"} [${entry.category}] "${entry.line}" expected=${entry.expected} actual=${actual.kind} reason=${actual.reason}`,
			);
		}
		buckets.set(entry.category, bucket);
	}

	const decisiveTotal = CORPUS.filter(
		(entry) => entry.expected !== "ambiguous",
	).length;
	const decisiveHit = [...buckets.entries()]
		.filter(([name]) => name !== "ambiguous")
		.reduce((sum, [, bucket]) => sum + bucket.hit, 0);
	const accuracy = decisiveHit / decisiveTotal;
	const report = [...buckets.entries()]
		.map(
			([name, bucket]) =>
				`${name}: ${bucket.hit}/${bucket.total} (${((bucket.hit / bucket.total) * 100).toFixed(1)}%) soft=${bucket.soft} hard=${bucket.miss}`,
		)
		.join("\n");

	console.log(
		`${report}\nin-sample regression matches: ${decisiveHit}/${decisiveTotal} (${(accuracy * 100).toFixed(2)}%) ambiguous-labels=${CORPUS.length - decisiveTotal} soft-misses=${soft}`,
	);
	if (accuracy < REGRESSION_MATCH_THRESHOLD) console.log(failures.join("\n"));
	expect(accuracy).toBeGreaterThanOrEqual(REGRESSION_MATCH_THRESHOLD);
});

test("router corpus benchmark measures warmed classification speed", () => {
	const warmupRounds = 10;
	const measuredRounds = 100;
	for (let round = 0; round < warmupRounds; round++) {
		for (const entry of CORPUS) routeLine(entry.line, table);
	}

	const samples: number[] = [];
	let classifications = 0;
	for (let round = 0; round < measuredRounds; round++) {
		const started = performance.now();
		for (const entry of CORPUS) {
			routeLine(entry.line, table);
			classifications++;
		}
		samples.push(performance.now() - started);
	}

	samples.sort((left, right) => left - right);
	const totalMs = samples.reduce((sum, sample) => sum + sample, 0);
	const averageMicroseconds = (totalMs * 1000) / classifications;
	const p50RoundMs = samples[Math.floor(samples.length * 0.5)] ?? 0;
	const p95RoundMs = samples[Math.floor(samples.length * 0.95)] ?? 0;
	console.log(
		`router speed: ${classifications} classifications, ${averageMicroseconds.toFixed(3)} us/classification, round p50=${p50RoundMs.toFixed(3)} ms p95=${p95RoundMs.toFixed(3)} ms`,
	);
	expect(classifications).toBe(CORPUS.length * measuredRounds);
	expect(totalMs).toBeGreaterThan(0);
});
