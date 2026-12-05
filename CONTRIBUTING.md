# Contributing to PA-AI-Testing-Harness

Thanks for your interest in contributing! This project is designed as a **centralized, strictly read-only, project-agnostic AI testing harness** that validates sibling full-stack repositories without touching their codebases.

## Issues vs. Pull Requests

Both are welcome:

- **Small bug fixes, doc tweaks, or obvious improvements:** Feel free to open a Pull Request directly.
- **New features, new tools/providers, or design changes:** Please open an Issue first so we can align on the approach before you invest time implementing it.

## Core Design Principles

Please keep these principles in mind when proposing changes:

1. **Keep `src/` strictly project-agnostic.** Never hard-code logic, ports, table names, or workarounds specific to any single target repository. Project-specific behavior belongs in `projects/<name>.yaml`.
2. **Protect the read-only boundary.** The exploratory AI agent must never be given file-writing or arbitrary shell tools against target projects, and filesystem reads must remain path-jailed (blocking traversal, symlink escapes, and `.env*` secret files).
3. **Prefer deterministic checks for repeatable invariants.** The harness orchestrates deterministic suites first and uses AI agents for diff-aware exploratory verification.
4. **Offline-testable by default.** Automated tests in `src/__tests__/` must run offline without requiring live LLM API keys (use `MockAgentProvider` or injected SDK clients).

## Local Development Setup

**Prerequisites:** Node.js 20+ (22+ recommended) and npm.

```bash
git clone https://github.com/groots/PA-AI-Testing-Harness.git
cd PA-AI-Testing-Harness
npm install
npx playwright install chromium
```

## Running Verification Checks

Before opening a Pull Request, make sure all three checks pass:

```bash
npm run typecheck
npm run build
npm test
```

You can also run a quick CLI smoke check against the built-in fixture (no API key required):

```bash
npm run harness -- list
npm run harness -- validate
npm run harness -- run sample-app --skip-agent
```

## Adding a New `AgentProvider`

1. Implement the `AgentProvider` interface in `src/agent/<name>-provider.ts`.
2. Reuse the shared `callWithRetry` helper from `src/agent/retry.ts` for transient `429`/`503`/`529` rate limits.
3. Respect `input.vision === false` when handling screenshot attachments.
4. Register the provider in `src/agent/factory.ts`, `src/config/schema.ts`, and `src/cli.ts`.
5. Add offline unit tests in `src/__tests__/providers.test.ts` using an injected mock client.

## Submitting a Pull Request

1. Fork the repository and create a feature branch from `main`.
2. Keep PRs focused and small where possible.
3. Include unit or end-to-end tests covering your changes.
4. Update `README.md` or `ROADMAP.md` if you add or change CLI flags, manifest fields, or behavior.
5. Make sure `projects/*` (except `projects/sample-app.yaml`) and `.env` are not committed.
