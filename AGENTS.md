# Agent Operating Rules — Centralized AI Testing Harness

This repository is an **independent, external verification harness** designed to validate sibling projects without letting a target project's coding agent grade or alter its own tests.

## 1. Rules for AI Agents Working on a Sibling / Target Project

If your active workspace or task is a **different project** (e.g., `../my-app`, `../web-client`, `../api-service`) and you are inspecting or running this harness:

- **DO NOT create, edit, or delete any file inside this repository** — including `src/`, `projects/*.yaml`, helper scripts, `package.json`, or `.env`.
- **DO NOT weaken journeys, skip checks, or patch `src/`** to make a sibling project pass.
- **You MAY run the harness read-only** (e.g., `npm run harness -- run <project>`) and read generated reports under `reports/<project>/.../report.md` to diagnose failures in your target project.
- **Testing a new feature or view:** Do **not** propose editing `projects/<name>.yaml` for every new screen or feature. Run the harness directly with `--spec "<what to verify>"` (add `--spec-only` to dedicate the full step budget to the new feature, and `--diff-ref HEAD~N` if already committed on `main`), and keep permanent view-specific regressions in your target project's own test suite.
- **Onboarding a new project:** If a manifest does not exist yet (or core boot/auth architecture changes), **output the proposed `projects/<name>.yaml` in chat** for the user (or a dedicated `testing-harness` session) to review and save.
- **Reporting harness gaps:** If you encounter a general limitation or bug in the harness itself (for example, tool ergonomics or repo discovery), **report it as actionable feedback in chat** rather than modifying this repo directly.

## 2. Rules for Agents Explicitly Developing `testing-harness`

Only when the user is explicitly working on `testing-harness` itself:

- **Keep `src/` strictly project-agnostic.** Never add hard-coded logic, URLs, table names, or workarounds specific to any single sibling repository. All project-specific behavior belongs in `projects/<name>.yaml`.
- **Protect the read-only boundary.** The exploratory AI agent must never be given file-writing or arbitrary shell tools against target projects.
- **Keep private manifests untracked.** `projects/*` (except `projects/sample-app.yaml`) and `.env` are gitignored by design — never force-add private project configs or credentials.
- **Verify changes before finishing:** Run `npm run typecheck`, `npm run build`, and `npm test`.
