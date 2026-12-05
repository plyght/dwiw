import { type BrainModelSettings, createBrain } from "./brain";
import type { BrainRequest } from "./protocol";

const brain = createBrain({
	provider: Bun.env.DWIW_PROVIDER || undefined,
	model: Bun.env.DWIW_MODEL || undefined,
});

function send(id: number, event: unknown) {
	process.stdout.write(`${JSON.stringify({ id, event })}\n`);
}

const inflight = new Set<Promise<void>>();

for await (const line of console) {
	if (!line.trim()) continue;
	const { id, request, settings } = JSON.parse(line) as {
		id: number;
		request: BrainRequest;
		settings?: BrainModelSettings;
	};
	const pending = brain
		.ask(request, (event) => send(id, event), settings)
		.catch((error) => {
			send(id, {
				type: "error",
				message: error instanceof Error ? error.message : String(error),
			});
			send(id, { type: "done" });
		})
		.finally(() => inflight.delete(pending));
	inflight.add(pending);
}

await Promise.allSettled([...inflight]);
