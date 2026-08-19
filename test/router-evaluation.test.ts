import { expect, test } from "bun:test";
import {
	assignSplit,
	type EvaluationEntry,
	evaluate,
	operationalRoute,
	parseJsonLines,
	wilson,
} from "../scripts/evaluate-router";

test("keeps every member of a cluster in one deterministic split", () => {
	const first = assignSplit("pair-17", "fixed-seed");
	expect(assignSplit("pair-17", "fixed-seed")).toBe(first);
	expect(["train", "dev", "holdout"]).toContain(first);
});

test("counts ambiguous and passthrough outcomes as operational commands", () => {
	expect(
		operationalRoute({ kind: "ambiguous", line: "x", reason: "test" }),
	).toBe("command");
	expect(
		operationalRoute({ kind: "passthrough", line: "x", reason: "test" }),
	).toBe("command");
});

test("reports false-command and false-request rates independently", () => {
	const result = evaluate(
		[
			{
				id: "request",
				line: "ordinary unresolved sentence",
				label: "intent",
				clusterId: "request",
				headResolved: true,
			},
			{
				id: "command",
				line: "explain",
				label: "command",
				clusterId: "command",
				headResolved: false,
			},
		],
		1,
	);
	expect(result.counts.falseCommands).toBe(1);
	expect(result.counts.falseRequests).toBe(1);
	expect(result.falseCommandRate.rate).toBe(1);
	expect(result.falseRequestRate.rate).toBe(1);
	expect(result).not.toHaveProperty("failures");
	expect(result.failureSummary).toEqual({
		"command->intent:intent:prose-score": 1,
		"intent->command:command:resolved-command": 1,
	});
	const detailed = evaluate(
		[
			{
				id: "request",
				line: "ordinary unresolved sentence",
				label: "intent",
				clusterId: "request",
				headResolved: true,
			},
		],
		1,
		true,
	);
	expect(detailed.failures).toHaveLength(1);
});

test("computes bounded Wilson intervals", () => {
	const empty = wilson(0, 0);
	const zero = wilson(0, 600);
	expect(empty).toEqual({ rate: 0, lower: 0, upper: 0 });
	expect(zero.lower).toBeLessThan(1e-15);
	expect(zero.upper).toBeGreaterThan(0);
	expect(zero.upper).toBeLessThan(0.01);
});

test("requires explicit external evaluation fields", () => {
	const entry: EvaluationEntry = {
		id: "one",
		line: "sample",
		label: "intent",
		clusterId: "pair-one",
		headResolved: false,
	};
	expect(parseJsonLines(`${JSON.stringify(entry)}\n`)).toEqual([entry]);
	expect(() => parseJsonLines('{"line":"missing fields"}')).toThrow();
	expect(() =>
		parseJsonLines(
			`${JSON.stringify(entry)}\n${JSON.stringify({ ...entry, id: "two", line: " SAMPLE " })}`,
		),
	).not.toThrow();
	expect(() =>
		parseJsonLines(
			`${JSON.stringify(entry)}\n${JSON.stringify({ ...entry, id: "three", clusterId: "different", line: " SAMPLE " })}`,
		),
	).toThrow();
	expect(() =>
		parseJsonLines(
			`${JSON.stringify(entry)}\n${JSON.stringify({ ...entry, id: "four", clusterId: "different", line: " SAMPLE " })}`,
			true,
		),
	).not.toThrow();
});
