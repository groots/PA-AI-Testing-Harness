# Roadmap

> **Guiding Principle:** *Build for real sibling projects first. If a capability removes real friction in our own day-to-day workflow, it will help others working the same way.*

## Current Status (v0.1 — Shipped)

- [x] Zero-touch centralized project manifests (`projects/<name>.yaml`) with `harness init`, `list`, `validate`, and `run`
- [x] Hybrid 4-phase pipeline: Git diff extraction → `preflight` hooks → fail-fast `deterministic` gate → managed `services` lifecycle → read-only AI exploratory agent
- [x] Sandboxed read-only FS tools (path jail + `.env` blocking), origin-restricted `http_request` with named `cookieSession` jars & `getSetCookie()`, and multi-user Playwright browser `session` contexts (`browser_wait_for`, `browser_select`, `browser_reset_session`, multimodal screenshots)
- [x] Automatic split child git-repo diff aggregation (e.g., `backend/` + `frontend/` repos under one project folder, or explicit `gitRepos` list)
- [x] Pluggable `AgentProvider` interface with **Gemini** (`@google/genai`), **Anthropic** (`@anthropic-ai/sdk`), and **OpenAI / OpenAI-compatible** (`openai` SDK for OpenAI, OpenRouter, Groq, Ollama), single-key auto-detection, shared 429/503/529 exponential backoff, and offline `MockAgentProvider`
- [x] Evidence-backed reporting (`report.md`, `report.json`, service logs, screenshots) with CI/hook-friendly exit codes (`0`, `1`, `2`)

---

## Phase 1 — Daily-Driver Reliability

*Focus: Smooth out real-world edges while dogfooding across 2–3 diverse sibling repositories.*

- [ ] **Responsive viewport switching:** Add optional desktop/mobile viewport switching in Playwright tools (builds on shipped `browser_wait_for` and `browser_select`).
- [ ] **`postflight` teardown hooks:** Complement `preflight` with optional cleanup commands (e.g., resetting seeded test data or temp files after a run).
- [ ] **Token & cost visibility:** Display token counts and estimated run cost in the terminal summary and `report.md` to make tuning `--max-steps` and models transparent.
- [ ] **Smarter `harness init` detection:** Auto-detect split frontend/backend layouts (`frontend/` + `backend/`), `docker-compose.yml` prerequisites, and common dev ports (Vite, Next.js, Express).

---

## Phase 2 — Frictionless Workflow Integration

*Focus: Make running the harness automatic without polluting target repositories.*

- [ ] **Git hook helper (`harness hook install <project>` / `uninstall`):** Manage local `.git/hooks/pre-push` hooks in sibling repos with selectable `--fast` (deterministic-only) or `--full` (hybrid) modes.
- [ ] **"Verify-before-done" coding-agent guide:** Document a concise rule/snippet so coding agents invoke `harness run <project> --json` at the end of a feature and iterate on structured findings while remaining strictly outside the harness.
- [ ] **Diff-aware journey triage:** Prioritize manifest journeys most impacted by `git diff` so large projects stay fast and cost-efficient on small changes.

---

## Phase 3 — Crystallizing Exploratory Findings into Permanent Coverage

*Focus: Turn one-off AI QA discoveries into zero-cost deterministic regression tests.*

- [ ] **Draft regression test export (`--draft-tests` / `harness draft-tests <run-id>`):** Generate ready-to-review Playwright, Vitest, or Pytest specs inside `reports/<project>/<run-id>/draft-tests/` (preserving the strictly read-only boundary on target repos).
- [ ] **Run history & trend comparison (`harness history <project>`):** Compare the latest run against previous runs (new vs. resolved findings, duration, and token trends).

---

## Phase 4 — Open-Source Multipliers

*Focus: Features that expand usefulness for both our repos and the broader community.*

- [x] **Additional `AgentProvider` backends:** Shipped Anthropic (`@anthropic-ai/sdk`) and OpenAI / OpenAI-compatible (`openai` SDK — supports OpenRouter, Groq, and local Ollama) alongside Gemini behind `src/agent/provider.ts`.
- [ ] **CI & PR integration:** Add `harness format-pr <report.json>` for sticky GitHub PR comments plus a reusable GitHub Actions workflow example.
- [x] **Repository CI:** GitHub Actions workflow (`.github/workflows/ci.yml`) running `typecheck`, `build`, and `npm test` on pushes and PRs.
- [ ] **README showcase:** Embed an anonymized real `report.md` example and screenshot in `README.md`.

---

## Deliberate Non-Goals (Anti-Roadmap)

- **No hosted web dashboard or server** — static Markdown/JSON reports and screenshots stay zero-maintenance and easy to inspect in any editor or CI artifact viewer.
- **No replacing deterministic test frameworks** — Playwright, Vitest, and Pytest should own repeatable unit/integration/E2E suites; the harness orchestrates them and layers diff-aware exploratory QA on top.
- **No required files inside target repositories** — maintaining a strict external, read-only boundary is the core design principle.
