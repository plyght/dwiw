export type ShellContext = {
	shell?: string;
	cwd: string;
	history: string[];
	lastOutput: string;
	lastExitCode?: number;
	memory?: string[];
	conversation?: { role: "user" | "assistant"; text: string }[];
};

export type BrainRequest = {
	type: "prompt";
	message: string;
	context: ShellContext;
};

export type BrainEvent =
	| { type: "text"; text: string }
	| { type: "proposal"; command: string; explanation?: string }
	| { type: "done" }
	| { type: "error"; message: string };
