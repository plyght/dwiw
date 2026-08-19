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

export type ToolActivityAction =
	| "read"
	| "search"
	| "list"
	| "edit"
	| "run"
	| "inspect"
	| "tool";

export type ToolActivity = {
	id: string;
	action: ToolActivityAction;
	target?: string;
	tool?: string;
};

export type BrainEvent =
	| { type: "text"; text: string }
	| { type: "narration"; text: string }
	| ({ type: "activity" } & ToolActivity)
	| { type: "proposal"; command: string; explanation?: string }
	| { type: "done" }
	| { type: "error"; message: string };
