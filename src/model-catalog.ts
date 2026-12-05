import { getCodexToken, isLoggedIn } from "./auth";

export type ModelProvider = "openai-codex" | "openai" | "anthropic";
export type ModelSpeed = "standard" | "fast" | "ultrafast";

export type CatalogModel = {
	id: string;
	name: string;
	speeds: ModelSpeed[];
	description?: string;
	contextWindow?: number;
	maxTokens?: number;
	input?: ("text" | "image")[];
	defaultReasoning?: string;
	supportedReasoning?: string[];
};

type CatalogResult = { models: CatalogModel[]; warning?: string };
type CatalogOptions = {
	fetch?: (url: URL, init: RequestInit) => Promise<Response>;
	getCodexToken?: typeof getCodexToken;
	openaiKey?: string;
	anthropicKey?: string;
};
type JsonObject = Record<string, unknown>;

const CODEX_CATALOG_VERSION = "0.174.0";
const OPENAI_ULTRAFAST_MODELS = new Set([
	"gpt-6.2-astra",
	"gpt-6.2-sol",
	"gpt-6-astra",
	"gpt-6.1-sol",
]);
const OPENAI_FAST_MODELS = new Set([
	...OPENAI_ULTRAFAST_MODELS,
	"gpt-6.1-terra",
	"gpt-6-luna",
	"gpt-6-sol",
	"gpt-5.6-sol",
	"gpt-5.6-terra",
	"gpt-5.6-luna",
	"gpt-5.5",
	"gpt-5.4",
	"gpt-5.4-mini",
	"gpt-5.2",
	"gpt-5.1",
	"gpt-5",
	"gpt-5-mini",
	"gpt-4.1",
	"gpt-4.1-mini",
	"gpt-4o",
	"gpt-4o-mini",
	"o3",
]);

export function normalizeModelSpeed(value: unknown): ModelSpeed {
	if (value === "fast" || value === "priority") return "fast";
	if (value === "ultrafast") return "ultrafast";
	return "standard";
}

export async function listModelProviders(): Promise<ModelProvider[]> {
	const providers: ModelProvider[] = [];
	if (await isLoggedIn()) providers.push("openai-codex");
	if (Bun.env.OPENAI_API_KEY) providers.push("openai");
	if (Bun.env.ANTHROPIC_API_KEY) providers.push("anthropic");
	return providers;
}

export async function listProviderModels(
	provider: ModelProvider,
	options: CatalogOptions = {},
): Promise<CatalogResult> {
	const signal = AbortSignal.timeout(8_000);
	const request = async (url: URL, headers: RequestInit["headers"]) => {
		let response: Response;
		try {
			response = await (options.fetch ?? fetch)(url, {
				headers,
				signal,
				redirect: "error",
			});
		} catch {
			throw new Error("Could not contact the model provider. Try again.");
		}
		if (!response.ok) {
			throw new Error(`The model provider returned HTTP ${response.status}.`);
		}
		try {
			const data = asObject(await response.json());
			if (data) return data;
		} catch {}
		throw new Error("The model provider returned an invalid catalog.");
	};

	let models: CatalogModel[];
	switch (provider) {
		case "openai-codex": {
			const headers = await codexHeaders(
				options.getCodexToken ?? getCodexToken,
			);
			const url = new URL("https://chatgpt.com/backend-api/codex/models");
			url.searchParams.set("client_version", CODEX_CATALOG_VERSION);
			const page = await request(url, headers);
			models = records(page.models)
				.filter((model) => model.visibility === "list")
				.sort(
					(a, b) =>
						(number(a.priority) ?? Infinity) - (number(b.priority) ?? Infinity),
				)
				.flatMap(codexModel);
			break;
		}
		case "openai": {
			const key = options.openaiKey ?? Bun.env.OPENAI_API_KEY;
			if (!key)
				throw new Error("Set OPENAI_API_KEY to list OpenAI API models.");
			const page = await request(new URL("https://api.openai.com/v1/models"), {
				Authorization: `Bearer ${key}`,
			});
			models = records(page.data)
				.sort((a, b) => (number(b.created) ?? 0) - (number(a.created) ?? 0))
				.flatMap(openaiModel);
			break;
		}
		case "anthropic": {
			const key = options.anthropicKey ?? Bun.env.ANTHROPIC_API_KEY;
			if (!key)
				throw new Error("Set ANTHROPIC_API_KEY to list Anthropic models.");
			const url = new URL("https://api.anthropic.com/v1/models");
			const headers = {
				"x-api-key": key,
				"anthropic-version": "2026-10-21",
			};
			const cursors = new Set<string>();
			models = [];
			url.searchParams.set("limit", "100");
			while (true) {
				const page = await request(url, headers);
				models.push(...records(page.data).flatMap(anthropicModel));
				if (page.has_more !== true) break;
				const cursor = page.last_id;
				if (typeof cursor !== "string" || !cursor || cursors.has(cursor)) {
					throw new Error(
						"Anthropic returned an invalid model catalog cursor.",
					);
				}
				cursors.add(cursor);
				url.searchParams.set("after_id", cursor);
			}
			break;
		}
	}
	return {
		models: [...new Map(models.map((model) => [model.id, model])).values()],
	};
}

async function codexHeaders(getToken: typeof getCodexToken): Promise<Headers> {
	let token: string | null;
	try {
		token = await getToken();
	} catch {
		throw new Error(
			"Could not refresh your Codex login. Run dwiw login again.",
		);
	}
	if (!token) throw new Error("Run dwiw login to list Codex models.");
	const headers = new Headers({ Authorization: `Bearer ${token}` });
	const payload = token.split(".")[1];
	if (payload) {
		try {
			const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
			const accountId =
				claims?.["https://api.openai.com/auth"]?.chatgpt_account_id;
			if (typeof accountId === "string") {
				headers.set("ChatGPT-Account-ID", accountId);
			}
		} catch {}
	}
	return headers;
}

function codexModel(model: JsonObject): CatalogModel[] {
	const id = modelId(model.slug);
	if (!id) return [];
	const speeds: ModelSpeed[] = ["standard"];
	const tierIds = Array.isArray(model.service_tiers)
		? records(model.service_tiers).map((tier) => tier.id)
		: array(model.additional_speed_tiers);
	const advertised = tierIds.map(normalizeModelSpeed);
	if (advertised.includes("fast")) speeds.push("fast");
	if (advertised.includes("ultrafast")) speeds.push("ultrafast");
	const input = array(model.input_modalities).filter(
		(modality): modality is "text" | "image" =>
			modality === "text" || modality === "image",
	);
	return [
		{
			id,
			name: label(model.display_name) ?? id,
			description: label(model.description),
			contextWindow: number(model.context_window),
			maxTokens: number(model.max_output_tokens),
			input: input.length ? input : undefined,
			defaultReasoning: label(model.default_reasoning_level),
			supportedReasoning: records(array(model.supported_reasoning_levels))
				.map((level) => level.effort)
				.filter((effort): effort is string => typeof effort === "string"),
			speeds,
		},
	];
}

function openaiModel(model: JsonObject): CatalogModel[] {
	const id = modelId(model.id);
	if (!id) return [];
	const base = id.replace(/-\d{4}-\d{2}-\d{2}$/, "");
	const textModel =
		/^(?:gpt-(?:4(?:o|\.1)|[5-9]\d*(?:\.\d+)?)(?:-|$)|o[1-9]\d*(?:-|$)|chat-latest$)/;
	const specialized =
		/(?:^|-)(?:audio|realtime|transcribe|search-preview|deep-research|image|tts)(?:-|$)/;
	if (!textModel.test(base) || specialized.test(base)) return [];
	const speeds: ModelSpeed[] = ["standard"];
	if (OPENAI_FAST_MODELS.has(base)) speeds.push("fast");
	if (OPENAI_ULTRAFAST_MODELS.has(base)) speeds.push("ultrafast");
	return [{ id, name: id, speeds }];
}

function anthropicModel(model: JsonObject): CatalogModel[] {
	const id = modelId(model.id);
	if (!id?.startsWith("claude-") || model.lifecycle === "retired") return [];
	const capabilities = asObject(model.capabilities);
	const effort = asObject(capabilities?.effort);
	return [
		{
			id,
			name: label(model.display_name) ?? id,
			contextWindow: number(model.max_input_tokens),
			maxTokens: number(model.max_tokens),
			input:
				asObject(capabilities?.image_input)?.supported === true
					? ["text", "image"]
					: undefined,
			supportedReasoning:
				effort &&
				["low", "medium", "high", "xhigh", "max"].filter(
					(level) => asObject(effort[level])?.supported === true,
				),
			speeds: ["standard"],
		},
	];
}

function asObject(value: unknown): JsonObject | undefined {
	if (value && typeof value === "object" && !Array.isArray(value)) {
		return value as JsonObject;
	}
}

function array(value: unknown): unknown[] {
	return Array.isArray(value) ? value : [];
}

function records(value: unknown): JsonObject[] {
	if (!Array.isArray(value)) {
		throw new Error("The model provider returned an invalid catalog.");
	}
	return value
		.map(asObject)
		.filter((item): item is JsonObject => item !== undefined);
}

function modelId(value: unknown): string | undefined {
	if (
		typeof value === "string" &&
		/^[a-z0-9][a-z0-9._:/-]{0,199}$/i.test(value)
	) {
		return value;
	}
}

function label(value: unknown): string | undefined {
	if (typeof value === "string") {
		return (
			value
				.replace(/[\p{Cc}\p{Cf}]/gu, "")
				.trim()
				.slice(0, 300) || undefined
		);
	}
}

function number(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value >= 0
		? value
		: undefined;
}
