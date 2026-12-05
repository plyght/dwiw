import { expect, test } from "bun:test";
import { listProviderModels, normalizeModelSpeed } from "../src/model-catalog";

test("Codex uses the account catalog and advertised tiers for each listed model", async () => {
	const claims = Buffer.from(
		JSON.stringify({
			"https://api.openai.com/auth": { chatgpt_account_id: "test-account" },
		}),
	).toString("base64url");
	const token = `header.${claims}.signature`;
	const requests: [URL, Headers][] = [];
	const { models } = await listProviderModels("openai-codex", {
		getCodexToken: async () => token,
		fetch: async (url, init) => {
			requests.push([url, new Headers(init.headers)]);
			return Response.json({
				models: [
					{ slug: "hidden", visibility: "hide", priority: 0 },
					{
						slug: "gpt-6.2-astra",
						visibility: "list",
						priority: 2,
						service_tiers: [{ id: "priority" }],
						additional_speed_tiers: ["fast", "ultrafast"],
					},
					{
						slug: "gpt-6.2-sol",
						display_name: "GPT-6.2 Sol",
						visibility: "list",
						priority: 1,
						context_window: 500_000,
						default_reasoning_level: "low",
						supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }],
						service_tiers: [{ id: "priority" }, { id: "ultrafast" }],
					},
					{
						slug: "older-model",
						visibility: "list",
						priority: 3,
						additional_speed_tiers: ["fast"],
					},
				],
			});
		},
	});
	expect(requests).toHaveLength(1);
	const [url, headers] = requests[0] ?? [];
	expect(url?.href).toBe(
		"https://chatgpt.com/backend-api/codex/models?client_version=0.174.0",
	);
	expect(headers?.get("chatgpt-account-id")).toBe("test-account");
	expect(headers?.get("authorization")).toBe(`Bearer ${token}`);
	expect(models.map((model) => [model.id, model.speeds])).toEqual([
		["gpt-6.2-sol", ["standard", "fast", "ultrafast"]],
		["gpt-6.2-astra", ["standard", "fast"]],
		["older-model", ["standard", "fast"]],
	]);
	expect(models[0]).toMatchObject({
		name: "GPT-6.2 Sol",
		contextWindow: 500_000,
		defaultReasoning: "low",
		supportedReasoning: ["low", "high"],
	});
});

test("OpenAI lists text models from the API and applies documented model speeds", async () => {
	const { models } = await listProviderModels("openai", {
		openaiKey: "test-key",
		fetch: async () =>
			Response.json({
				data: [
					{ id: "gpt-6.2-astra-2026-11-19", created: 3 },
					{ id: "gpt-4o-mini", created: 2 },
					{ id: "gpt-5-nano", created: 1 },
					{ id: "gpt-image-2.5-flare", created: 4 },
					{ id: "gpt-4o-audio-preview", created: 4 },
					{ id: "text-embedding-3-large", created: 0 },
				],
			}),
	});
	expect(models.map((model) => [model.id, model.speeds])).toEqual([
		["gpt-6.2-astra-2026-11-19", ["standard", "fast", "ultrafast"]],
		["gpt-4o-mini", ["standard", "fast"]],
		["gpt-5-nano", ["standard"]],
	]);
});

test("Anthropic follows pagination and keeps provider metadata without OpenAI speeds", async () => {
	const pages: (string | null)[] = [];
	const { models } = await listProviderModels("anthropic", {
		anthropicKey: "test-key",
		fetch: async (url) => {
			const cursor = url.searchParams.get("after_id");
			pages.push(cursor);
			if (!cursor) {
				return Response.json({
					data: [
						{
							id: "claude-sonnet-5",
							display_name: "Claude Sonnet 5",
							max_input_tokens: 600_000,
							max_tokens: 32_000,
						},
					],
					has_more: true,
					last_id: "claude-sonnet-5",
				});
			}
			return Response.json({
				data: [
					{ id: "claude-opus-4-8" },
					{ id: "claude-retired", lifecycle: "retired" },
				],
				has_more: false,
			});
		},
	});
	expect(pages).toEqual([null, "claude-sonnet-5"]);
	expect(models.map((model) => [model.id, model.speeds])).toEqual([
		["claude-sonnet-5", ["standard"]],
		["claude-opus-4-8", ["standard"]],
	]);
	expect(models[0]).toMatchObject({
		name: "Claude Sonnet 5",
		contextWindow: 600_000,
		maxTokens: 32_000,
	});
});

test("model speeds normalize legacy priority and unknown values", () => {
	expect(normalizeModelSpeed("priority")).toBe("fast");
	expect(normalizeModelSpeed("ultrafast")).toBe("ultrafast");
	expect(normalizeModelSpeed("flex")).toBe("standard");
});

test("a rejected API key reports the HTTP error without exposing the response body", async () => {
	await expect(
		listProviderModels("openai", {
			openaiKey: "test-key",
			fetch: async () => new Response("API-key details", { status: 401 }),
		}),
	).rejects.toThrow("The model provider returned HTTP 401.");
});
