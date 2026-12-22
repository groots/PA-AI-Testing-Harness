# PA-AI-Testing-Harness

[![CI](https://github.com/groots/PA-AI-Testing-Harness/actions/workflows/ci.yml/badge.svg)](https://github.com/groots/PA-AI-Testing-Harness/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

**Agents write code; independent systems verify what ships.**

A centralized, zero-touch, read-only AI testing harness for validating changes across separate full-stack, API, and data-heavy repositories — **without adding harness files or dependencies to those repos**, and without letting a project's coding agent grade or weaken its own tests.

> [!IMPORTANT]
> **Independence Rule (For Users & AI Agents):** Do **not** modify `testing-harness` (neither `src/` nor `projects/*.yaml`) from a sibling project's coding session to make that project pass. Sibling-project agents should treat this directory as **read/execute-only** — run `harness run <project>`, inspect `reports/`, and print any proposed manifest changes or general harness feedback in chat for separate review. See [AGENTS.md](./AGENTS.md).

## Architecture

```mermaid
flowchart TD
    CLI["CLI / CI Gate: harness run <project>"] --> Manifest["Load projects/<name>.yaml\n(Zero files in target repo)"]
    Manifest --> Git["Extract git status & diff\n(Single repo or split child repos)"]
    Git --> Pre["Phase 0: Preflight\n(DB readiness, migrations, fixtures)"]
    Pre --> Det["Phase 1: Deterministic Gate\n(Unit, integration, SQL reconciliation, build — fail fast)"]
    Det -- "Failed" --> Report
    Det -- "Passed" --> Svc["Phase 2: Managed Service Lifecycle\n(Boot API + Web, healthchecks, live log buffer)"]
    Svc --> Agent["Phase 3: Read-Only AI Exploratory QA\n(Gemini / Anthropic Claude / OpenAI / Ollama)"]
    Agent <--> Tools["Sandboxed Tools:\nPath-Jailed FS | Service Logs | HTTP + Cookie/Bearer | Multi-User Playwright + Vision"]
    Agent --> Teardown["Guaranteed Process-Group Teardown"]
    Teardown --> Report["Phase 4: Evidence & Release Artifacts\nreport.md | report.json | logs | screenshots | format-pr | history | draft-tests"]
```

### Hybrid 4-Phase Pipeline

1. **Git Context Extraction:** Reads `git status`, branch/SHA, changed files, and unified `git diff` from the target repo (automatically aggregating split child `.git` repos like `backend/` + `frontend/`).
2. **Phase 0 — Preflight Prerequisites (Optional):** Runs setup/readiness checks (e.g., `pg_isready`, `docker compose up -d`, Prisma migrations, seed fixtures) before tests or services boot.
3. **Phase 1 — Deterministic Gate (Fail-Fast):** Runs the project's own deterministic checks (`typecheck`, `lint`, unit/integration tests, SQL/data reconciliation checks, `build`). Stops immediately on failure so LLM tokens aren't wasted on broken builds.
4. **Phase 2 — Service Lifecycle Manager:** Boots API and/or web servers in isolated process groups, waits for HTTP healthchecks, buffers live `stdout`/`stderr` logs, and guarantees clean teardown on completion or `Ctrl+C`.
5. **Phase 3 — AI Exploratory QA (Gemini, Anthropic Claude, OpenAI / OpenRouter / Ollama):** Dispatches a strictly **read-only** QA verifier equipped with path-jailed file reads (with an FS-call budget so tracing never starves live journeys), service log inspection, origin-restricted `http_request` (auto JSON `Content-Type`, `bearerToken`, named `cookieSession` jars), and multi-user Playwright browser contexts (`browser_select`, `browser_wait_for`, `browser_reset_session`, multimodal screenshot inspection).
6. **Phase 4 — Evidence, PR Sign-Off, Quality History & Regression Test Drafting:** Persists `report.md`, `report.json`, logs, and screenshots under `reports/<project>/<run-id>/`, and powers `format-pr`, `history`, and `draft-tests`.

---

## Sample Output

### Terminal Summary
```text
[FAIL] sample-app (feat/validation@8a41c2d, 14.82s)
  Preflight: 2/2 passed (0.41s)
  Deterministic: 3/3 passed (4.12s)
    ✓ typecheck (1.10s)
    ✓ unit-tests (0.94s)
    ✓ build (2.08s)
  Exploratory (anthropic/claude-sonnet-4-5): FAIL (11 steps, 2 finding(s), 2 screenshot(s))
    Detected an unhandled HTTP 500 on empty task payload and a console.error on home page render.
    - [HIGH] POST /api/tasks returns HTTP 500 on empty title
    - [HIGH] Uncaught console.error on initial home page load
  Report: ./reports/sample-app/20261212-111500-8a41c2d/report.md
```

### Excerpt from `report.md`
```markdown
### Findings
#### [HIGH] (api) POST /api/tasks returns HTTP 500 on empty title
Server crashed instead of returning a 400 validation error when `title` is empty.

**Reproduction Steps:**
1. Send `POST http://localhost:4173/api/tasks` with `{"title": ""}`.

**Evidence:**
- Observed HTTP 500: `{"error":"Unhandled server crash on invalid title"}`
- Service log (`web.log`): `TypeError: Cannot read properties of undefined`

### Recommended Deterministic Regression Tests
- Assert `POST /api/tasks` with empty/whitespace `title` returns HTTP 400 and never 500.
- Assert `/` renders with zero browser `console.error` or uncaught `pageerror` events.
```

---

## One-Time Setup

```bash
npm install
npx playwright install chromium
cp .env.example .env
```

Edit `.env` and add credentials for **any one** supported LLM provider (if only one provider is configured, the harness auto-detects it):

```dotenv
# Option 1: Google Gemini (default when multiple keys are set)
GEMINI_API_KEY=your-gemini-api-key-here
# GEMINI_MODEL=gemini-3.5-flash-lite

# Option 2: Anthropic (Claude)
# ANTHROPIC_API_KEY=your-anthropic-api-key-here
# ANTHROPIC_MODEL=claude-sonnet-4-5

# Option 3: OpenAI / OpenRouter / local Ollama
# OPENAI_API_KEY=your-openai-api-key-here
# OPENAI_MODEL=gpt-4o-mini
# OPENAI_BASE_URL=http://localhost:11434/v1
```

Verify your installation using the built-in sample app fixture (no API key needed for `--skip-agent`):

```bash
npm run harness -- list
npm run harness -- run sample-app --skip-agent
```

> **Optional:** Run `npm run build && npm link` to use `harness ...` directly instead of `npm run harness -- ...`.

---

## Onboarding a Project (Zero-Touch)

All project manifests live centrally inside `testing-harness/projects/` (`projects/*` except `sample-app.yaml` is gitignored so private configs stay local). See ready-to-adapt templates in [examples/](./examples/):
- [examples/fullstack-multiuser.yaml](./examples/fullstack-multiuser.yaml) — Split-repo SPA + API with multi-user sessions
- [examples/data-pipeline-reconciliation.yaml](./examples/data-pipeline-reconciliation.yaml) — SQL/pipeline reconciliation + analytics API & dashboard
- [examples/github-actions-ci.yml](./examples/github-actions-ci.yml) — Reusable CI release gate with sticky PR comments

### 1. Scaffold and validate a manifest

```bash
npm run harness -- init ../my-web-app
# Review and tune projects/my-web-app.yaml (ports, healthchecks, journeys)
npm run harness -- validate my-web-app
```

> **Tip (`localhost` vs `127.0.0.1`):** Browsers and `allowedOrigins` treat `http://localhost:5173` and `http://127.0.0.1:5173` as **different origins** for CORS and cookies. Always match the hostname your app's CORS and API client expect (usually `localhost`).

---

## Day-to-Day Workflows

### Run diff-aware hybrid verification
```bash
# Default provider (or auto-detected from .env)
npm run harness -- run my-web-app

# Focus verification with inline acceptance criteria or a spec file (tested FIRST, before baseline journeys)
npm run harness -- run my-web-app --spec "Verify dark mode toggle persists across reloads"
npm run harness -- run my-web-app --spec ./specs/checkout-flow.md

# Dedicate 100% of the step budget to --spec criteria only (skip baseline manifest journeys)
npm run harness -- run my-web-app --spec-only --spec "Verify /dashboard, /settings, and /invite flows"

# Opt-in non-blocking UX & technical recommendations alongside functional QA
npm run harness -- run my-web-app --recommend
npm run harness -- run my-web-app --recommend ux
npm run harness -- run my-web-app --recommend technical

# Fast deterministic-only loop while iterating
npm run harness -- run my-web-app --skip-agent

# Run all sibling repos with pending git changes
npm run harness -- run --all --changed-only
```

### Switch LLM providers, models, or local Ollama
```bash
# Anthropic Claude
npm run harness -- run my-web-app --provider anthropic --model claude-sonnet-4-5

# OpenAI
npm run harness -- run my-web-app --provider openai --model gpt-4o-mini

# Local Ollama (pass --no-vision for text-only models)
npm run harness -- run my-web-app --provider openai --base-url http://localhost:11434/v1 --model qwen2.5-coder:14b --no-vision

# Google Gemini with automatic failover if the primary model hits 503 UNAVAILABLE
npm run harness -- run my-web-app --provider gemini --fallback-provider anthropic
npm run harness -- run my-web-app --provider gemini --fallback-model gemini-2.5-flash
```

### Track quality baselines, format PR sign-offs & draft regression tests
```bash
# 1. Track pass rate, severity counts, duration, tokens & latest finding deltas
npm run harness -- history my-web-app

# 2. Format any report.json into a sticky GitHub PR / release sign-off comment
npm run harness -- format-pr ./reports/my-web-app/<run-id>/report.json --out pr-comment.md

# 3. Promote findings into ready-to-review Playwright, Vitest, or Pytest specs
#    (saved inside reports/<project>/<run-id>/draft-tests/ to preserve the read-only boundary)
npm run harness -- draft-tests ./reports/my-web-app/<run-id>/report.json --framework playwright
npm run harness -- draft-tests ./reports/my-web-app/<run-id>/report.json --framework pytest --template-only

# 4. Run opt-in meta-evals on the harness's own QA agent (prompt/model regression check)
npm run eval -- --list-cases
npm run eval -- --provider gemini --trials 2
npm run eval -- --compare ./reports/_evals/<baseline-run>/eval-report.json
```

---

## Reading Results & Exit Codes

```text
reports/<project>/<YYYYMMDD-HHMMSS>-<short-sha>/
├── report.md          # Human-readable report with scenarios, repro steps, evidence & screenshots
├── report.json        # Full machine-readable run report
├── logs/
│   └── <service>.log  # Captured stdout/stderr from every booted service
├── screenshots/
│   └── 01-*.png       # Full-page Playwright screenshots inspected by the agent
└── draft-tests/       # Optional drafted regression tests + human review checklist
```

| Status | Default Exit Code | `--strict` Exit Code | Meaning |
| :--- | :---: | :---: | :--- |
| `pass` | `0` | `0` | Deterministic checks passed and exploratory testing found no issues. |
| `warn` | `0` | `1` | Deterministic checks passed; exploratory testing noted minor/non-blocking caveats. |
| `fail` | `1` | `1` | A deterministic check failed or the AI agent found a concrete bug/regression. |
| `error` | `2` | `2` | Invalid manifest, preflight failure, service healthcheck failure, or missing credentials. |

---

## CLI Reference

| Command | Description |
| :--- | :--- |
| `harness list` | List all project manifests in `projects/` and verify sibling paths exist. |
| `harness validate [project]` | Validate one or all project manifests without executing tests. |
| `harness init <path> [--name <n>] [--force]` | Inspect a sibling project (read-only) and scaffold `projects/<name>.yaml`. |
| `harness run <project>` | Run hybrid verification for a single configured project. |
| `harness run --all [--changed-only]` | Run verification across all configured projects (or only changed ones). |
| `harness format-pr <report.json> [--out <file>]` | Format a run report into a sticky GitHub PR / release sign-off comment. |
| `harness history <project> [--limit <n>] [--json]` | Display quality baseline metrics, token totals, and run-to-run finding deltas. |
| `harness draft-tests <report.json> [--framework ...]` | Export draft `playwright`, `vitest`, or `pytest` regression tests into `reports/.../draft-tests/`. |
| `harness eval [--case ...] [--trials <n>] [--compare <file>]` | Run opt-in live meta-evals against `fixtures/sample-app` to benchmark prompts, tools, and models. |

### `harness run` Flags

- `--skip-preflight` — Skip Phase 0 preflight prerequisite checks.
- `--skip-deterministic` — Skip Phase 1 deterministic commands.
- `--skip-agent` — Skip Phase 2 & 3 (service boot + AI exploratory testing).
- `--force-agent` — Run the AI agent even if Phase 1 deterministic checks fail.
- `--continue-on-error` — Run all deterministic steps instead of stopping at the first failure.
- `--spec <textOrFile>` — Feature description or path to a spec file to focus verification (tested **first** before baseline journeys; requires explicit `[SPEC]` scenario outcomes so skipped spec criteria cannot silently pass).
- `--spec-only` — Focus exploratory QA exclusively on `--spec` criteria (skips baseline manifest journeys while preserving auth/environment instructions).
- `--diff-ref <ref>` — Override git diff base ref (e.g., `main...HEAD`, `HEAD~1`).
- `--provider <name>` — Select LLM provider (`gemini`, `anthropic`, or `openai`). Auto-detects when only one provider key is set in `.env`.
- `--model <name>` — Override LLM model (defaults: `gemini-3.5-flash-lite`, `claude-sonnet-4-5`, `gpt-4o-mini`).
- `--fallback-provider <name>` — Automatic fallback provider on `503`/`429`/`529` outages after retries (also configurable via `HARNESS_FALLBACK_PROVIDER` or `exploratory.fallbackProvider`).
- `--fallback-model <name>` — Automatic fallback model on `503`/`429`/`529` outages after retries (also configurable via `HARNESS_FALLBACK_MODEL`, `GEMINI_FALLBACK_MODEL`, or `exploratory.fallbackModel`).
- `--base-url <url>` — Override API base URL (e.g., OpenRouter or local Ollama `http://localhost:11434/v1`).
- `--no-vision` — Disable inline PNG screenshot attachments for text-only models (screenshots still save to `reports/`).
- `--recommend [areas]` — Collect strictly non-blocking UX and/or technical recommendations (`all`, `ux`, `technical`, or `ux,technical`) observed in screenshots, DOM snapshots, API timing/headers, and logs. Never affects pass/fail status or exit codes.
- `--max-steps <n>` — Override maximum agent tool-calling turns.
- `--strict` — Exit with code `1` on `warn` verdicts as well as `fail`.
- `--json` — Emit structured JSON report(s) to `stdout` (ideal for scripts, hooks, or CI).

---

## Automating Runs (Git Hooks & CI)

### Local `pre-push` Git Hook (Zero-Touch on Tracked Files)
Create `../my-web-app/.git/hooks/pre-push` (`chmod +x`):
```bash
#!/usr/bin/env bash
set -euo pipefail
HARNESS_DIR="/path/to/testing-harness"
(cd "$HARNESS_DIR" && npm run harness -- run my-web-app --skip-agent)
```

### GitHub Actions Release Gate
See [examples/github-actions-ci.yml](./examples/github-actions-ci.yml) for a complete workflow that runs the harness on PRs, uploads `reports/` artifacts, posts a sticky PR comment via `harness format-pr`, and enforces exit codes.

---

## Safety & Isolation

- **Read-only on target repos:** The AI agent has no file-writing or arbitrary shell tools; it cannot edit project code or weaken tests to force a pass.
- **Path-jailed file reads & FS-call budget:** File inspection is confined to the target project root (blocking `../` traversal, symlink escapes, and `.env*` secrets) and capped on live runs so source tracing never starves live journeys.
- **Origin-restricted networking:** HTTP and Playwright navigations are restricted to `allowedOrigins`.
- **Guaranteed teardown:** Spawned dev servers run in isolated process groups and are terminated automatically on completion, error, or `SIGINT`/`SIGTERM`.

---

## Roadmap & Contributing

- See [ROADMAP.md](./ROADMAP.md) for planned phases and design non-goals.
- See [CONTRIBUTING.md](./CONTRIBUTING.md) for local setup, design principles, and PR guidelines.
- Licensed under the [MIT License](./LICENSE).
