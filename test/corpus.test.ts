import { expect, test } from "bun:test";
import { routeLine } from "../src/router";
import { CORPUS, RESOLVED } from "./corpus";

const table = { resolves: (token: string) => RESOLVED.has(token) };

const ACCURACY_THRESHOLD = 0.97;

type Bucket = { total: number; hit: number; soft: number; miss: number };

test("corpus has enough labeled lines", () => {
	expect(CORPUS.length).toBeGreaterThanOrEqual(250);
});

test("router classifies the corpus above the accuracy threshold", () => {
	const buckets = new Map<string, Bucket>();
	const failures: string[] = [];
	let hit = 0;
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
			hit++;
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

	const accuracy = hit / CORPUS.length;
	const report = [...buckets.entries()]
		.map(
			([name, bucket]) =>
				`${name}: ${bucket.hit}/${bucket.total} (${((bucket.hit / bucket.total) * 100).toFixed(1)}%) soft=${bucket.soft} hard=${bucket.miss}`,
		)
		.join("\n");

	console.log(
		`${report}\noverall: ${hit}/${CORPUS.length} (${(accuracy * 100).toFixed(2)}%) soft=${soft}`,
	);
	if (accuracy < ACCURACY_THRESHOLD) console.log(failures.join("\n"));
	expect(accuracy).toBeGreaterThanOrEqual(ACCURACY_THRESHOLD);
});
