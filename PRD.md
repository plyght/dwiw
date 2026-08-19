# dwiw — Product Requirements Document

> **Name:** `dwiw` — *do what I want*. The classic Unix/Lisp term for a system that infers your intent instead of taking you literally.
> **Status:** design locked.
> **One-liner:** A shell-agnostic overlay that lets you type normal commands *or* natural language on the same line — commands run instantly and natively, natural language is handled by an AI agent — with no mode switch and no required prefix. As instant as a normal shell.

---

## 1. Vision & thesis

Today you either use a shell (fast, native, no intelligence) or an AI tool (intelligent, but a separate mode/app/prefix you opt into). `dwiw` collapses them into **one input line**:

- Type `ls`, `git status`, `z foo` → resolves and execs **natively, instantly, model never consulted.**
- Type `Summarize the big files here` or `why did that fail?` → routed to an AI brain that may inspect or edit workspace files before returning an answer or proposing one command.
- **No mode switch. No mandatory prefix. No perceptible latency on real commands.**

The non-negotiable property: **it must feel exactly like your normal shell.** Any design that taxes ordinary commands with inference, startup cost, or a ritual prefix is rejected.

### Why this is unoccupied
We surveyed 8 existing implementations (butterfish, nl-sh, aichat, shell_gpt, open-interpreter, ai-shell, yai, mods) + Warp + Copilot CLI. Findings:
- Every required capability exists **individually** — free routing, seamless line, real shell, deep agent, local models — but **no project combines them on one line.**
- **Nobody routes on capability resolution.** Everyone routes on an explicit signal: orthography (butterfish), a `.`/flag/hotkey (aichat/shell_gpt/ai-shell), or an always-on LLM (yai). Routing on *whether the token actually resolves* is the unclaimed insight.
- **Nobody auto-escalates local↔cloud.** All treat model choice as static config.

**Closest prior art: butterfish** (MIT, Go) — a real PTY overlay with a free router and a real agent loop. It got the *architecture* right but routes on a crude orthographic trick (uppercase first letter) instead of capability resolution, and is OpenAI-only. **`dwiw` is butterfish's category, done with a real resolution-based router and a model-agnostic, pluggable brain.** Butterfish is our plumbing + UX reference.

---

## 2. Locked decisions

| Area | Decision |
|---|---|
| **Foundation** | Shell-agnostic **PTY overlay** (butterfish technique). NOT a fish fork, NOT a from-scratch shell. Wraps the user's existing shell. |
| **Language** | **Bun/TypeScript** primary (overlay + brain, one repo, fits Bun-only rule, pi integration). **Plain C** as a *surgical* escape hatch for the low-level PTY / hot-path inner loop — only if profiling shows Bun adds perceptible latency. Start pure Bun. |
| **Router** | **Deterministic, no ML model.** Capitalization (natural prior) + in-process capability resolution + word-list scoring + keyword lists. Microsecond hashset lookups. |
| **Brain** | Own Bun process using `pi-ai` for bounded tool-call loops, over stdio JSON-RPC. Not the opaque `pi` CLI. |
| **Models** | **Cloud-first in v1** (configurable provider/model, sensible default). Local-first + auto-escalation = later milestone. |
| **Brain behavior** | **One request, bounded foreground loop.** List, search, read, and exactly edit workspace files across at most five tool rounds and eight calls, then return one editable command or a short answer. |
| **Proposal UX** | **Inline-populate by default** (butterfish style), with configurable automatic execution. |
| **Onboarding** | A short first-run terminal flow selects proposal behavior and model provider. `dwiw setup` reruns the same flow with current choices preselected. Non-interactive launches never block on setup. |
| **Execution** | AI-proposed commands are **populated into the editable prompt by default**. Users may enable `autoRun` to submit non-guarded proposals automatically. Commands run in the user's real shell session (cwd/env/history persist). |
| **Interaction** | Requests resolve **foreground**. Exactly one recent user-and-agent exchange may resolve a brief follow-up; older turns are available through an on-demand local session-history tool. There are no autonomous tasks or background jobs. |
| **Safety** | **Workspace-bounded tools plus human-controlled shell proposals.** Native file tools reject paths and symlinks outside cwd, cap reads/results, and require a unique exact match for atomic edits. Destructive-guard warnings and full confirmation force shell proposals into editable review even when `autoRun` is enabled. OS sandboxing deferred. |
| **Context** | **Inject redacted shell context** (recent history + last command output) and exactly one recent user-and-agent exchange into the brain. Persist a compact local session journal, but retrieve older turns only through `session_history`; optionally retrieve exact repository provenance through `sdt_history`. |
| **Plugins** | **Full public plugin system in v1** (API + loader + docs), built on pi's extension mechanism. Native plugins dogfood the same API. |
| **v1 built-ins** | Shell-context injection, Memory, private session journal, and on-demand history tools. |
| **Platform** | macOS first (darwin); Linux close behind (PTY approach is portable). Target shells: **fish first**, then zsh/bash. |

---

## 3. Architecture

```
┌──────────────────────────────────────────────────────────────┐
│  dwiw OVERLAY  (Bun; C for hot path if needed)                │
│                                                                │
│  • spawns user's $SHELL (fish/zsh/bash) as a child over a PTY  │
│  • intercepts stdin/stdout, buffers history + last output      │
│  • shell bindings resolve aliases, functions, and builtins     │
│  • owns an in-process table of executable names from $PATH     │
│                                                                │
│   on Enter ─► ROUTER (deterministic, µs) ─┐                    │
│                                           │                    │
│      resolves / parses as command ────────┼─► child $SHELL     │
│                                           │   (native exec,    │
│      looks like intent ───────────────────┘   job control,     │
│                    │                          pipes — free)    │
│                    ▼                                            │
│              BRAIN (stdio JSON-RPC)                             │
└────────────────────┼───────────────────────────────────────────┘
                     ▼
┌──────────────────────────────────────────────────────────────┐
│  dwiw BRAIN  (Bun; bounded pi-ai tool loop)                   │
│  • pi-ai          → multi-provider LLM client (cloud v1)       │
│  • workspace      → list, search, read, exact replacement      │
│  • history        → on-demand session journal + optional sdt    │
│  • PLUGIN HOST    → loads native + third-party plugins         │
│       native: shell-context, memory                            │
│  • returns: visible tool activity + command | short text       │
└──────────────────────────────────────────────────────────────┘
```

**Why shell-native resolution + an overlay table:** the shell binding checks its own aliases, functions, and builtins before consulting the overlay. Ordinary resolved commands execute immediately. Resolved words that commonly begin English requests are sent through the deterministic router, whose in-process `$PATH` table treats resolution as evidence rather than an unconditional verdict. None of these checks use a model.

---

## 4. The router (deterministic, instant)

Runs on every Enter, over the full line buffer. **No inference. No model. Hashset lookups + counting over a handful of tokens** — orders of magnitude under the shell's own fork+exec cost.

### Signal pipeline (first decisive signal wins)
1. **Pass-through guards** — empty line, or an interactive child process is running (vim/ssh/less) → forward untouched.
2. **Explicit overrides** (optional, configurable, highest priority) — a dedicated key or configured cue forces command / intent / agent. For users who want determinism. Never *required*.
3. **Hard shell structure** — reserved syntax, assignments, explicit paths, flags, operators, redirections, URLs, and quoted operands → **command**.
4. **Resolution fast path** — ordinary builtins, aliases, functions, and `$PATH` binaries → **command**, exec natively. Covers `ls -la`, `git status`, `z foo`, `codex build this`.
5. **Collision dispatch** — resolved English words such as `what`, `find`, `make`, and `open` reach the local scorer instead of bypassing it.
6. **Word-list scoring** — question grammar, pronouns, determiners, contractions, request verbs, and sentence shape can override mere resolution when hard command evidence is absent.
7. **Resolved fallback** — remaining resolved lines → command; remaining unresolved lines → intent.

### Resolved-word collisions
Resolution proves that a command exists, not that the full line was intended as its invocation. Dwiw therefore keeps ordinary resolved commands on the immediate shell path while locally scoring English-collision heads. `what does this repo do?` is an intent; `what ./file.c` is a command. Normal use requires no prefix.

### Design principles
- **Capitalization is sufficient, not necessary.** Capitalize and just talk (the butterfish feel), *or* type lowercase prose and the scorer still routes it. Either works.
- **Cheap to override, not perfect to predict.** Genuine ambiguity is information-theoretic — a tie-breaker must exist. Make misroutes a **one-key correction** (flip command↔intent, re-run), not a re-typed line. Recovery, not a prefix tax.
- **Assets, not a runtime:** word-lists (English dict + StackOverflow/tech terms) and the command dict (free from `$PATH` + shell completions). Static data, loaded once.

### Non-goal (explicit)
- **No BERT-Tiny / ONNX classifier.** Warp's deterministic word-scorer (their model's own panic-fallback) is proof the deterministic path suffices. An inference engine on shell startup / the hot path violates the instant-as-a-normal-shell requirement. The tiny model may return *later* as an opt-in, lazy-loaded adjudicator — off by default, never on the hot path.

---

## 5. The brain (pi-composed, RPC)

A long-lived Bun process, spawned once by the overlay, addressed over stdio JSON-RPC.

- **Composition:** import `@earendil-works/pi-ai` for multi-provider model calls and native tool continuations. We control the prompt, tools, limits, and model choice — not a black-box CLI.
- **Protocol:** JSON lines. Overlay → brain: `{ type: "prompt", message, context }`. Brain → overlay: events (`narration`, `activity`, `proposal`, `text`, `error`, `done`).
- **Models:** cloud-first, provider-agnostic via pi-ai. Configurable; ship a sensible default. **Local + tiering is deferred (cloud-first now), designed-for** — model is chosen per request, so escalation is a later policy layer, not a rearchitecture.
- **Execution of proposals:** populate the editable line and wait by default. With `autoRun` enabled, non-guarded proposals are submitted automatically. Commands execute in the **real shell session**, so cwd/env/history persist. No detached subprocess with its own state.
- **Workspace tools:** `list_files`, `search_text`, `read_file`, and `replace_text` execute locally inside cwd. `session_history` retrieves older turns from a persistent local journal only when the agent needs them; `sdt_history` is optionally available in sdt repositories for exact file-change provenance. Assistant narration, tool calls with concise targets, and the final answer remain visible in chronological order as permanent terminal transcript lines. They never enter the editable command line. Tool results remain internal to the loop and are sent back to the configured model provider.
- **Session journal:** completed turns append to private `0600` JSONL files under `~/.dwiw/sessions`. Records include the request, final answer or proposal, tool outcomes, and bounded before/after descriptions for exact replacements. Journal files are never read on the command path or ordinary AI path; only `session_history` reads them.
- **Safety:** `destructiveGuard` and `confirmAll` force proposals into editable review even when `autoRun` is enabled. Optional: a **destructive-guard** warning for `rm -rf`/`dd`/force-push/redirects and full review mode. No OS sandbox in v1.

---

## 6. Interaction depth

Every request is foreground and bounded to five tool rounds and eight total calls before a tools-disabled final synthesis. The brain can inspect and exactly edit files within cwd, then returns one editable command or a short answer. It does not execute arbitrary shell commands, manage long plans, or create background jobs. Exactly one recent user-and-agent exchange may resolve a brief corrective follow-up. Older turns live in a persistent local session journal and are retrieved only when the agent calls `session_history`; exact repository provenance is optionally retrieved through `sdt_history` in an sdt repository.

The deterministic native-command path performs no session-history or VCS work. An ordinary AI request also performs no journal or sdt lookup unless the model explicitly invokes a history tool. This keeps persistence and repository inspection completely off the common path.

---

## 7. Plugin system (full, public)

Built on dwiw's small shell-oriented ESM interface. Plugins can inject context, observe routed requests, persist state, and post-process proposals. Native plugins use the same interface.

- **Plugin surface (v1):** inject context into prompts, observe routed requests, persist state, and post-process proposals.
- **Native plugins shipped in v1:**
  - **shell-context** — recent history + last command's output → brain (the "why did that fail? / fix it" magic). **Privacy: redact + cap** — obvious secrets (API keys, tokens, `.env`-style values) are scrubbed and payload size is capped before anything leaves the machine.
  - **memory** — persistent facts/preferences across sessions ("I use bun, not npm"), recalled into relevant prompts. **Policy: explicit + suggested** — you can say "remember X"; the system may also *suggest* remembering something it noticed, which you approve. Nothing is stored silently.
- **In-session context:** dwiw retains exactly one recent user-and-agent exchange for brief follow-ups such as "no, without sudo." A compact persistent local journal is available through `session_history`, and exact sdt provenance is available through optional `sdt_history`; neither is loaded automatically.
- **Later:** command-history-awareness (bias proposals to your tools/aliases), local-tiering policy, sandbox policy — all as plugins on the same API.

---

## 8. Scope — core vs. deferred

### Core (what makes it itself)
- PTY overlay wrapping the user's shell (fish first; zsh/bash).
- Deterministic router (capitalization + resolution table + word-list scoring + keyword lists), with one-key correction.
- Brain process composed from pi packages; cloud model (configurable).
- Bounded workspace-tool loop plus command proposals with **inline-populate UX**.
- Editable proposal by default, with configurable automatic execution for non-guarded proposals; execution occurs in the real shell session.
- Shell-context injection + memory (native plugins).
- Public plugin API + loader + docs.
- One hot user-and-agent exchange for corrective follow-ups, plus a persistent local session journal and on-demand `session_history` and optional `sdt_history` tools.

### Deferred (designed-for, not now)
- Local model + local↔cloud auto-escalation (cloud-first to start).
- OS sandboxing.
- The BERT-Tiny/ONNX adjudicator (deterministic router only).
- Autosuggest/ghost-completions (butterfish's most expensive feature).
- Embeddings/RAG over local files.

---

## 9. Build dependencies (order emerges from these — not a schedule)

No fixed phases, no timeline. These are hard dependencies; sequence them however the work reveals it should go.

- The **PTY overlay** (transparent wrap of `$SHELL`, zero perceptible latency) underlies everything — the router and brain attach to it.
- The **deterministic router** needs the shell binding's native resolver + the overlay's `$PATH` resolution table.
- The **brain adapter** maps provider responses to `proposal`/`text`/`error` events and isolates pi API churn.
- **Native plugins** (shell-context, memory) are built as internal modules first; the **public plugin contract** is frozen and published only after they reveal what the API needs.
- **Brief follow-up context** layers on once bounded tool calls + real-shell proposal execution work.
- **Deferred items** (§8) attach later without rearchitecture.

The single thing worth doing *first*, because it de-risks the core assumption, is the **overlay spike**: prove `$SHELL` wraps with no perceptible latency (vim/ssh/job-control intact). Everything else is dependency-ordered, not time-boxed.

---

## 9.5 Build vs. assemble

`pi-ai` provides model discovery, provider clients, tool-call types, and Codex OAuth. dwiw owns the long-lived JSON-lines sidecar, bounded continuation loop, workspace tool execution, provider failure handling, shell context, proposal parsing, and plugin API. The dependency is pinned exactly and isolated behind the brain adapter.

The PTY overlay, deterministic router, shell integrations, resolution policy, editable-proposal behavior, context redaction, and memory policy are pi-independent.

## 10. Resolved positions & residual risks

Every question below is **decided** — no ambiguity left. What stays genuinely uncertain is flagged as residual risk to *watch*, not a choice to re-litigate.

**Decided:**
- **Command resolution.** Shell bindings check aliases, functions, builtins, reserved words, and commands using shell-native builtins on every Enter. The overlay builds its external-command table from `$PATH` at startup.
- **Latency budget.** Hard target: **Enter→route decision < 1 ms** — imperceptible, far under the shell's own fork+exec. Build pure **Bun** first, profile against this budget, and drop the inner loop to **C via FFI only if the budget is missed.** A measured gate, not a guess.
- **Routing misclassification.** Hard shell structure and ordinary resolved commands remain native fast paths. Resolved English-collision heads are classified locally from full-line structure. Overrides remain emergency recovery controls, never required workflow.
- **Context privacy.** Decided (§7): **redact + cap** before any shell context leaves the machine.
- **Confirm / safety.** Decided (§5): proposals wait on the editable prompt by default; `destructiveGuard` and `confirmAll` force review when automatic execution is configured.
- **Bun vs pi's npm/Node toolchain.** pi is consumed as prebuilt MIT packages (runs under Bun); we *build* only our own code with Bun.

**Residual risks (watch — already mitigated as far as they can be):**
- **pi API churn.** pi is pre-1.0. Reduced, not removed, by pinning an exact version and isolating pi types behind the brain adapter (§9.5). Treat upstream bumps as deliberate migrations.
- **Context redaction.** Pattern-based redaction covers common credentials but cannot prove that every possible secret format is removed.
- **Moat.** The novelty is the *insight* (resolution routing + pluggable pi brain), not the code — butterfish is ~2 changes away. Accepted: built first as a tool we want daily; defensibility is secondary.

---

## 11. Stack & rules
- **Bun only** for all JS/TS we write (no npm/yarn/pnpm). pi packages consumed as-is.
- **Plain C** only where measured-necessary for the hot path, via Bun FFI.
- **MIT-compatible** throughout (pi is MIT; butterfish is MIT reference — learn design, don't copy non-permissive code).
- No secrets/telemetry embedded. Permissive licenses only for new deps.
