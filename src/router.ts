import type { ResolutionTable } from "./resolution";

export type RouteDecision =
	| { kind: "command"; line: string; reason: string }
	| { kind: "intent"; line: string; reason: string }
	| { kind: "passthrough"; line: string; reason: string }
	| { kind: "ambiguous"; line: string; reason: string };

const AGENT_CLIS = new Set([
	"aichat",
	"aider",
	"amp",
	"claude",
	"codex",
	"crush",
	"cursor-agent",
	"droid",
	"gemini",
	"goose",
	"opencode",
	"pi",
	"q",
	"sgpt",
]);

const FUNCTION_WORDS = new Set([
	"a",
	"about",
	"above",
	"after",
	"again",
	"against",
	"all",
	"almost",
	"along",
	"already",
	"also",
	"although",
	"always",
	"am",
	"among",
	"an",
	"and",
	"another",
	"any",
	"anymore",
	"anything",
	"are",
	"around",
	"as",
	"at",
	"back",
	"be",
	"became",
	"because",
	"been",
	"before",
	"behind",
	"being",
	"below",
	"besides",
	"best",
	"better",
	"between",
	"both",
	"but",
	"by",
	"came",
	"can",
	"cannot",
	"cant",
	"come",
	"could",
	"couldnt",
	"did",
	"didnt",
	"do",
	"does",
	"doesnt",
	"doing",
	"done",
	"dont",
	"down",
	"during",
	"each",
	"either",
	"else",
	"enough",
	"even",
	"ever",
	"every",
	"everything",
	"few",
	"for",
	"from",
	"further",
	"gave",
	"give",
	"going",
	"gone",
	"got",
	"had",
	"has",
	"have",
	"havent",
	"having",
	"he",
	"her",
	"here",
	"hers",
	"him",
	"his",
	"how",
	"however",
	"i",
	"id",
	"if",
	"ill",
	"im",
	"in",
	"instead",
	"into",
	"is",
	"isnt",
	"it",
	"its",
	"ive",
	"just",
	"keeps",
	"kind",
	"least",
	"less",
	"let",
	"lets",
	"like",
	"little",
	"lot",
	"made",
	"many",
	"maybe",
	"me",
	"might",
	"mine",
	"more",
	"most",
	"much",
	"must",
	"my",
	"myself",
	"need",
	"needs",
	"never",
	"nothing",
	"now",
	"of",
	"off",
	"often",
	"on",
	"once",
	"one",
	"ones",
	"only",
	"onto",
	"or",
	"other",
	"others",
	"our",
	"ours",
	"out",
	"over",
	"own",
	"please",
	"probably",
	"quite",
	"rather",
	"really",
	"right",
	"same",
	"seem",
	"seems",
	"several",
	"she",
	"should",
	"shouldnt",
	"since",
	"so",
	"some",
	"someone",
	"something",
	"somewhere",
	"still",
	"such",
	"sure",
	"than",
	"that",
	"thats",
	"the",
	"their",
	"theirs",
	"them",
	"then",
	"there",
	"theres",
	"these",
	"they",
	"theyre",
	"thing",
	"things",
	"think",
	"this",
	"those",
	"though",
	"through",
	"till",
	"to",
	"together",
	"too",
	"toward",
	"under",
	"unless",
	"until",
	"up",
	"upon",
	"us",
	"very",
	"want",
	"wants",
	"was",
	"wasnt",
	"way",
	"we",
	"went",
	"were",
	"weve",
	"what",
	"whatever",
	"whats",
	"when",
	"whenever",
	"where",
	"wheres",
	"whether",
	"which",
	"while",
	"who",
	"whoever",
	"whom",
	"whos",
	"whose",
	"why",
	"will",
	"with",
	"within",
	"without",
	"wont",
	"would",
	"wouldnt",
	"yet",
	"you",
	"your",
	"youre",
	"yours",
]);

const QUESTION_WORDS = new Set([
	"am",
	"are",
	"can",
	"could",
	"did",
	"do",
	"does",
	"had",
	"has",
	"have",
	"how",
	"is",
	"may",
	"might",
	"should",
	"was",
	"were",
	"what",
	"whats",
	"when",
	"where",
	"wheres",
	"which",
	"who",
	"whos",
	"whose",
	"why",
	"will",
	"would",
]);

const PRONOUNS = new Set([
	"anything",
	"everyone",
	"everything",
	"he",
	"her",
	"him",
	"i",
	"it",
	"its",
	"me",
	"mine",
	"my",
	"myself",
	"nothing",
	"our",
	"ours",
	"she",
	"someone",
	"something",
	"that",
	"their",
	"them",
	"these",
	"they",
	"this",
	"those",
	"us",
	"we",
	"whatever",
	"whoever",
	"you",
	"your",
	"yours",
]);

const DETERMINERS = new Set([
	"a",
	"all",
	"an",
	"another",
	"any",
	"each",
	"every",
	"her",
	"his",
	"its",
	"my",
	"our",
	"some",
	"that",
	"the",
	"their",
	"these",
	"this",
	"those",
	"your",
]);

const REQUEST_VERBS = new Set([
	"add",
	"break",
	"bump",
	"check",
	"clean",
	"convert",
	"create",
	"debug",
	"delete",
	"describe",
	"disable",
	"draft",
	"enable",
	"explain",
	"figure",
	"finish",
	"generate",
	"ignore",
	"investigate",
	"migrate",
	"optimize",
	"refactor",
	"remind",
	"remove",
	"rename",
	"revert",
	"rewrite",
	"rollback",
	"scaffold",
	"setup",
	"show",
	"summarise",
	"summarize",
	"teach",
	"tell",
	"tidy",
	"translate",
	"undo",
	"upgrade",
	"walk",
	"write",
]);

const PROSE_COLLISION_HEADS = new Set([
	"at",
	"clear",
	"date",
	"diff",
	"file",
	"find",
	"free",
	"grep",
	"head",
	"history",
	"install",
	"join",
	"kill",
	"last",
	"less",
	"look",
	"make",
	"more",
	"open",
	"patch",
	"read",
	"say",
	"screen",
	"script",
	"set",
	"sleep",
	"sort",
	"split",
	"test",
	"time",
	"top",
	"touch",
	"type",
	"watch",
	"yes",
]);

const OPERATOR = /^(\||\|\||&&|;|&|>|>>|<|<<|2>|2>&1|>&)$/;
const INLINE_OPERATOR =
	/(\s\|\s|\s\|\|\s|\s&&\s|\s>>?\s|\s<\s|2>&1|;\s|\$\(|`)/;
const ENV_ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
const FLAG = /^-{1,2}[A-Za-z0-9]/;
const URL = /^[a-z][a-z0-9+.-]*:\/\//i;
const EXTENSION = /^[\w@~./-]+\.[A-Za-z0-9]{1,6}$/;
const GLOB = /[*?]|\[[^\]]+\]/;
const HOST_PORT = /^[\w.-]+:\d+/;
const PATHY = /^(\.|\.\.|~|\/)|\//;
const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)+$/i;
const WORDY = /^[a-z']+$/i;
const PROSE_FLOOR = 2.5;
const COMMAND_MARGIN = 2;
const INTENT_MARGIN = 1.5;

export function routeLine(
	line: string,
	table: Pick<ResolutionTable, "resolves">,
	childActive = false,
): RouteDecision {
	const trimmed = line.trim();
	if (!trimmed || childActive)
		return {
			kind: "passthrough",
			line,
			reason: childActive ? "child-active" : "empty",
		};

	if (trimmed.startsWith("!!"))
		return {
			kind: "intent",
			line: trimmed.slice(2).trim(),
			reason: "forced-intent",
		};
	if (trimmed.startsWith("::"))
		return {
			kind: "command",
			line: trimmed.slice(2).trim(),
			reason: "forced-command",
		};

	const tokens = tokenize(trimmed);
	const [first = ""] = tokens;
	const head = normalize(first);
	const firstResolved = table.resolves(first) || table.resolves(head);

	if (AGENT_CLIS.has(head))
		return { kind: "command", line: trimmed, reason: "agent-cli" };

	if (hasUnbalancedQuote(trimmed))
		return { kind: "passthrough", line, reason: "open-quote" };

	if (isSelfEvidentShell(trimmed, tokens))
		return { kind: "command", line: trimmed, reason: "shell-syntax" };

	const score = scoreLine(trimmed, tokens);

	if (firstResolved) {
		if (
			isProseCollisionHead(head) &&
			!isResolvedLookupCommand(head, tokens, trimmed) &&
			!hasStrongShellOperand(tokens) &&
			score.prose >= PROSE_FLOOR &&
			score.prose >= score.command + INTENT_MARGIN
		)
			return { kind: "intent", line: trimmed, reason: "resolved-prose" };
		return { kind: "command", line: trimmed, reason: "resolved-command" };
	}

	if (score.command >= score.prose + COMMAND_MARGIN)
		return { kind: "command", line: trimmed, reason: "shell-shaped" };
	if (score.command >= PROSE_FLOOR && score.prose < score.command)
		return { kind: "ambiguous", line: trimmed, reason: "unresolved-shellish" };
	if (score.prose >= score.command + INTENT_MARGIN)
		return { kind: "intent", line: trimmed, reason: "prose-score" };

	return { kind: "intent", line: trimmed, reason: "unresolved-default" };
}

function isWordChar(char: string | undefined) {
	return char !== undefined && /[A-Za-z0-9]/.test(char);
}

export function isApostrophe(line: string, index: number) {
	return (
		line[index] === "'" &&
		isWordChar(line[index - 1]) &&
		isWordChar(line[index + 1])
	);
}

export function hasUnbalancedQuote(line: string) {
	let quote: string | undefined;
	for (let index = 0; index < line.length; index++) {
		const char = line[index];
		if (char === "\\") {
			index++;
			continue;
		}
		if (quote) {
			if (char === quote) quote = undefined;
			continue;
		}
		if (char === '"') quote = char;
		else if (char === "'" && !isApostrophe(line, index)) quote = char;
	}
	return quote !== undefined;
}

function tokenize(line: string) {
	const tokens: string[] = [];
	let current = "";
	let quote: string | undefined;
	for (let index = 0; index < line.length; index++) {
		const char = line[index] as string;
		if (quote) {
			current += char;
			if (char === quote) quote = undefined;
			continue;
		}
		if (char === '"' || (char === "'" && !isApostrophe(line, index))) {
			quote = char;
			current += char;
			continue;
		}
		if (/\s/.test(char)) {
			if (current) tokens.push(current);
			current = "";
			continue;
		}
		current += char;
	}
	if (current) tokens.push(current);
	return tokens;
}

function normalize(raw: string) {
	return raw
		.toLowerCase()
		.replace(/[^a-z0-9']+$/g, "")
		.replace(/^[^a-z0-9']+/g, "")
		.replace(/'/g, "");
}

function isQuoted(raw: string) {
	return raw.startsWith('"') || raw.startsWith("'");
}

function isSelfEvidentShell(trimmed: string, tokens: string[]) {
	const first = tokens[0] ?? "";
	if (ENV_ASSIGN.test(first)) return true;
	if (/^(\.\/|\.\.\/|~\/|\/)/.test(first)) return true;
	if (first === "sudo" || first === "command" || first === "exec") return true;
	if (INLINE_OPERATOR.test(trimmed)) return true;
	return tokens.some((token) => OPERATOR.test(token));
}

function isProseCollisionHead(head: string) {
	return QUESTION_WORDS.has(head) || PROSE_COLLISION_HEADS.has(head);
}

function isResolvedLookupCommand(
	head: string,
	tokens: string[],
	trimmed: string,
) {
	if (head === "who" && tokens.length === 3)
		return (
			normalize(tokens[1] ?? "") === "am" && normalize(tokens[2] ?? "") === "i"
		);
	if (head === "grep" && tokens.length === 3 && !trimmed.endsWith("?"))
		return true;
	return (
		(head === "what" || head === "which") &&
		tokens.length === 2 &&
		!trimmed.endsWith("?")
	);
}

function hasStrongShellOperand(tokens: string[]) {
	return tokens.slice(1).some((raw) => {
		if (isQuoted(raw)) return true;
		if (FLAG.test(raw) || ENV_ASSIGN.test(raw) || OPERATOR.test(raw))
			return true;
		if (URL.test(raw) || HOST_PORT.test(raw)) return true;
		if (PATHY.test(raw) || EXTENSION.test(raw)) return true;
		return GLOB.test(raw) && !/^[A-Za-z']+\?$/.test(raw);
	});
}

function scoreLine(trimmed: string, tokens: string[]) {
	let prose = 0;
	let command = 0;
	let alphabetic = 0;

	for (let index = 0; index < tokens.length; index++) {
		const raw = tokens[index] ?? "";
		if (WORDY.test(raw)) alphabetic++;

		if (isQuoted(raw)) {
			command += 1.5;
			continue;
		}
		if (FLAG.test(raw)) {
			command += raw.startsWith("--") ? 2.8 : 2.5;
			continue;
		}
		if (ENV_ASSIGN.test(raw) || OPERATOR.test(raw)) {
			command += 3;
			continue;
		}
		if (URL.test(raw) || HOST_PORT.test(raw)) {
			command += 2.5;
			continue;
		}
		if (PATHY.test(raw) || GLOB.test(raw)) {
			command += 2;
			continue;
		}
		if (EXTENSION.test(raw)) {
			command += 2;
			continue;
		}
		if (KEBAB.test(raw)) {
			command += 0.8;
			continue;
		}
		if (/^\d+$/.test(raw)) {
			command += 0.4;
			continue;
		}
		if (/^\d+(\.\d+)?[a-z%]+$/i.test(raw)) {
			command += 1.2;
			continue;
		}

		const word = normalize(raw);
		if (!word) continue;
		if (FUNCTION_WORDS.has(word)) prose += 1.2;
		if (index === 0) {
			if (QUESTION_WORDS.has(word)) prose += 3.5;
			else if (PRONOUNS.has(word) || DETERMINERS.has(word)) prose += 2.5;
			else if (REQUEST_VERBS.has(word)) prose += 1.8;
			else if (WORDY.test(raw)) prose += 0.8;
			if (/^[A-Z]/.test(raw)) prose += 0.5;
		} else if (index === 1 && PRONOUNS.has(word)) {
			prose += 2.5;
		} else if (QUESTION_WORDS.has(word) && index <= 3) {
			prose += 0.8;
		}
		if (DETERMINERS.has(word)) {
			const next = normalize(tokens[index + 1] ?? "");
			if (next && WORDY.test(next) && !FUNCTION_WORDS.has(next)) prose += 0.8;
		}
		if (/'(s|t|re|ll|ve|m|d)$/i.test(raw) || CONTRACTIONS.has(word))
			prose += 1.5;
	}

	if (trimmed.endsWith("?")) prose += 3;
	if (tokens.length >= 4 && alphabetic === tokens.length) prose += 1.5;
	if (tokens.length >= 6) prose += 1.2;
	if (tokens.length >= 10) prose += 1.2;

	return { prose, command };
}

const CONTRACTIONS = new Set([
	"cant",
	"couldnt",
	"didnt",
	"doesnt",
	"dont",
	"hasnt",
	"havent",
	"im",
	"isnt",
	"its",
	"ive",
	"shouldnt",
	"thats",
	"theres",
	"theyre",
	"wasnt",
	"whats",
	"wheres",
	"whos",
	"wont",
	"wouldnt",
	"youre",
]);
