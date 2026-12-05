# Centralized AI Testing Harness

A standalone, zero-touch TypeScript testing harness for validating changes across separate full-stack/web repositories located in sibling directories (`../<project>`), **without adding harness files or dependencies to those repos**.

> [!IMPORTANT]
> **Independence Rule (For Users & AI Agents):** Do **not** modify `testing-harness` (neither `src/` nor `projects/*.yaml`) from a sibling project's coding session to make that project pass. Sibling-project agents should treat this directory as **read/execute-only** — run `harness run <project>`, inspect `reports/`, and print any proposed manifest changes or general harness feedback in chat for separate review. See [AGENTS.md](./AGENTS.md).

## How It Works

Every `harness run` executes a four-phase hybrid pipeline:

1. **Git Context Extraction:** Reads `git status`, current branch/SHA, changed files, and unified `git diff` from the target sibling repo (automatically aggregating split child `.git` repos like `backend/` + `frontend/` when the parent directory isn't a single git repo).
2. **Phase 0 — Preflight Prerequisites (Optional):** Runs setup/readiness checks (e.g., `docker compose up -d` or `pg_isready`) before tests or dev servers boot.
3. **Phase 1 — Deterministic Gate (Fail-Fast):** Runs the project's own deterministic checks (`typecheck`, `lint`, `test`, `build`). Stops immediately if broken so AI tokens aren't wasted on failing builds.
4. **Phase 2 — Service Lifecycle Manager:** Boots the project's API and/or web dev servers in isolated process groups, waits for HTTP healthchecks, buffers live `stdout`/`stderr` logs, and guarantees clean teardown on exit or `Ctrl+C`.
5. **Phase 3 — AI Exploratory Testing (Multi-Provider: Gemini, Anthropic, OpenAI / Ollama):** Dispatches a strictly **read-only** exploratory QA agent equipped with path-jailed file readers, service log inspection, origin-restricted HTTP requests (with optional per-user cookie jars & Bearer tokens), and headless Chromium (Playwright) browser tools supporting isolated multi-user sessions and multimodal screenshot inspection.
6. **Phase 4 — Evidence-Backed Reporting:** Prints a concise terminal summary and saves `report.md`, `report.json`, service logs, and PNG screenshots under `reports/<project>/<run-id>/`.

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

> **Optional:** If you want to run `harness ...` directly from anywhere instead of `npm run harness -- ...`, run `npm run build && npm link`.

---

## Onboarding a Sibling Project

All project definitions live inside `testing-harness/projects/` — nothing is added to your sibling repositories. (`projects/*` except `sample-app.yaml` is gitignored by default so your private sibling repo manifests and helper scripts stay local.)

### 1. Scaffold a project manifest

Point `init` at a sibling directory. It reads `package.json` (read-only) to detect scripts and writes `projects/<name>.yaml`:

```bash
npm run harness -- init ../my-web-app
```

### 2. Review and tune `projects/<name>.yaml`

Adjust ports, healthcheck endpoints, environment variables, and the core user journeys you want guarded against regressions:

```yaml
name: my-web-app
path: ../my-web-app                  # Relative to testing-harness/ (or absolute path)
baseBranch: main                     # Branch to diff against
# gitRepos: [backend, frontend]      # Optional: explicit child git repos (auto-detected if omitted)

preflight:                           # Optional Phase 0: ensure DB/Docker prerequisites are ready
  - name: postgres-ready
    command: docker compose up -d postgres
    timeoutMs: 30000

deterministic:                       # Phase 1: run sequentially, fail fast
  - name: typecheck
    command: npm run typecheck
    timeoutMs: 60000
  - name: unit-tests
    command: npm test
    timeoutMs: 120000

services:                            # Phase 2: booted before the AI agent runs
  - name: api
    command: npm run dev:api
    url: http://localhost:4000
    healthcheck: http://localhost:4000/health
    startupTimeoutMs: 30000
    env:
      NODE_ENV: test
  - name: web
    command: npm run dev:web
    url: http://localhost:5173
    healthcheck: http://localhost:5173
    startupTimeoutMs: 30000

exploratory:                         # Phase 3: AI agent configuration
  enabled: true
  maxSteps: 25
  allowedOrigins:                    # Match the exact hostname your app's CORS/cookies expect!
    - http://localhost:4000
    - http://localhost:5173
  journeys:                          # Regression invariants checked alongside the git diff
    - "Home page renders with zero console or uncaught page errors"
    - "Users can create, view, and delete a record end-to-end"
    - "API returns 4xx (not 500) on invalid payloads"
  instructions: |                    # Optional extra context (e.g., seeded test login)
    Authenticate via POST http://localhost:4000/api/test-auth/login using cookieSession: "organizer"
    (or separate browser sessions "organizer" and "invitee" for multi-user UI flows).
```

> **Tip (`localhost` vs `127.0.0.1`):** Browsers and `allowedOrigins` treat `http://localhost:5173` and `http://127.0.0.1:5173` as **different origins** for CORS and cookies. Always match the hostname your frontend API client and backend CORS allowlist use (usually `localhost`).

### 3. Validate the manifest

```bash
npm run harness -- validate my-web-app
```

---

## Day-to-Day Usage

### Validate a feature or bugfix before pushing

Work normally in your sibling repo (uncommitted edits or commits on a feature branch), then run the harness from `testing-harness/`:

```bash
# Diff-aware hybrid validation (deterministic checks + live AI exploratory testing)
npm run harness -- run my-web-app
```

Give the agent extra focus by passing a feature description or a path to a spec/PRD file with `--spec`:

```bash
# Inline acceptance criteria
npm run harness -- run my-web-app --spec "Verify dark mode toggle persists across reloads and doesn't break form contrast"

# Or point to a markdown/text spec file
npm run harness -- run my-web-app --spec ./specs/checkout-flow.md
```

### Fast loop while still iterating (deterministic only)

Skip booting services and skip Gemini while rapidly fixing lint/type/unit test failures:

```bash
npm run harness -- run my-web-app --skip-agent
```

### Re-run only the AI exploratory agent

If deterministic tests already passed and you only want to re-run live UI/API verification:

```bash
npm run harness -- run my-web-app --skip-deterministic
```

### Validate multiple sibling repos at once

```bash
# Run every configured project that has uncommitted edits or branch changes
npm run harness -- run --all --changed-only

# Run all configured projects regardless of git status
npm run harness -- run --all
```

### Compare against a specific commit or branch

```bash
npm run harness -- run my-web-app --diff-ref HEAD~2
npm run harness -- run my-web-app --diff-ref origin/develop...HEAD
```

### Switch LLM providers, models, or local Ollama

```bash
# Use Anthropic Claude
npm run harness -- run my-web-app --provider anthropic --model claude-sonnet-4-5

# Use OpenAI
npm run harness -- run my-web-app --provider openai --model gpt-4o-mini

# Use local Ollama (pass --no-vision for text-only models)
npm run harness -- run my-web-app --provider openai --base-url http://localhost:11434/v1 --model qwen2.5-coder:14b --no-vision

# Deeper Gemini model with larger step budget
npm run harness -- run my-web-app --provider gemini --model gemini-3.5-pro --max-steps 35
```

---

## Reading Results & Reports

After each run, the terminal displays a summary badge (`[PASS]`, `[WARN]`, `[FAIL]`, or `[ERROR]`), deterministic step timings, any agent findings, and the path to the saved report directory:

```text
reports/<project>/<YYYYMMDD-HHMMSS>-<short-sha>/
├── report.md          # Human-readable report with scenarios, repro steps, evidence & screenshots
├── report.json        # Full machine-readable run report
├── logs/
│   └── <service>.log  # Captured stdout/stderr from every booted service
└── screenshots/
    └── 01-*.png       # Full-page Playwright screenshots inspected by the agent
```

### Closing the feedback loop

When the AI agent verifies a new feature or catches a bug, check the **Recommended Deterministic Regression Tests** section of `report.md`. Converting high-value findings into permanent unit or Playwright tests inside the target project prevents future regressions at zero token cost.

### Verdicts & Exit Codes

| Status | Default Exit Code | `--strict` Exit Code | Meaning |
| :--- | :---: | :---: | :--- |
| `pass` | `0` | `0` | Deterministic checks passed and exploratory testing found no issues. |
| `warn` | `0` | `1` | Deterministic checks passed; exploratory testing noted minor/non-blocking caveats. |
| `fail` | `1` | `1` | A deterministic check failed or the AI agent found a concrete bug/regression. |
| `error` | `2` | `2` | Invalid manifest, missing project directory, service failed healthcheck, or missing API key. |

---

## CLI Reference

| Command | Description |
| :--- | :--- |
| `harness list` | List all project manifests in `projects/` and verify sibling paths exist. |
| `harness validate [project]` | Validate one or all project manifests without executing tests. |
| `harness init <path> [--name <n>] [--force]` | Inspect a sibling project (read-only) and scaffold `projects/<name>.yaml`. |
| `harness run <project>` | Run hybrid verification for a single configured project. |
| `harness run --all [--changed-only]` | Run verification across all configured projects (or only changed ones). |

### `harness run` Flags

- `--skip-preflight` — Skip Phase 0 preflight prerequisite checks.
- `--skip-deterministic` — Skip Phase 1 deterministic commands.
- `--skip-agent` — Skip Phase 2 & 3 (service boot + AI exploratory testing).
- `--force-agent` — Run the AI agent even if Phase 1 deterministic checks fail.
- `--continue-on-error` — Run all deterministic steps instead of stopping at the first failure.
- `--spec <textOrFile>` — Feature description or path to a spec file to focus verification.
- `--diff-ref <ref>` — Override git diff base ref (e.g., `main...HEAD`, `HEAD~1`).
- `--provider <name>` — Select LLM provider (`gemini`, `anthropic`, or `openai`). Auto-detects when only one provider key is set in `.env`.
- `--model <name>` — Override LLM model (defaults: `gemini-3.5-flash-lite`, `claude-sonnet-4-5`, `gpt-4o-mini`).
- `--base-url <url>` — Override API base URL (e.g., OpenRouter or local Ollama `http://localhost:11434/v1`).
- `--no-vision` — Disable inline PNG screenshot attachments for text-only models (screenshots still save to `reports/`).
- `--max-steps <n>` — Override maximum agent tool-calling turns.
- `--strict` — Exit with code `1` on `warn` verdicts as well as `fail`.
- `--json` — Emit structured JSON report(s) to `stdout` (ideal for scripts, hooks, or CI).

---

## Automating Runs (Git Hooks & CI)

### Local `pre-push` Git Hook (Zero-Touch on Tracked Files)

Because `.git/hooks/` is untracked in every git repo, you can wire any sibling repository to call the harness automatically before pushing without committing anything to that repo.

Create `../my-web-app/.git/hooks/pre-push` (and run `chmod +x ../my-web-app/.git/hooks/pre-push`):

```bash
#!/usr/bin/env bash
set -euo pipefail

HARNESS_DIR="/path/to/testing-harness"

# Fast deterministic gate on every push (remove --skip-agent to run full AI verification)
(cd "$HARNESS_DIR" && npm run harness -- run my-web-app --skip-agent)
```

### CI / Scripting

Because the CLI is headless, returns deterministic exit codes (`0`/`1`/`2`), and supports `--json`, you can invoke the same command from CI (e.g., GitHub Actions) with `GEMINI_API_KEY` provided as a secret:

```bash
npm run harness -- run my-web-app --strict --json > harness-result.json
```

---

## Safety & Isolation

- **Read-only on target repos:** The AI agent has no file-writing or arbitrary shell tools; it cannot edit project code or weaken tests to force a pass.
- **Path-jailed file reads:** File inspection is strictly confined to the target project root (rejecting `../` traversal, symlink escapes, and `.env*` secret files).
- **Origin-restricted networking:** HTTP and Playwright browser navigations are restricted to `allowedOrigins` (defaulting to the project's configured local service URLs).
- **Guaranteed teardown:** Spawned dev servers run in isolated process groups and are terminated automatically on completion, error, or `SIGINT`/`SIGTERM`.

---

## Roadmap

See [ROADMAP.md](./ROADMAP.md) for planned phases and design non-goals.
