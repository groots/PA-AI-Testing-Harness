# Security Policy

## Security Model

`PA-AI-Testing-Harness` is designed to run an exploratory AI testing agent safely against local sibling repositories:

- **Read-only filesystem jail (`src/tools/fs-tools.ts`):** The agent has no file-writing or arbitrary shell tools. File reads are confined to the resolved target project root, blocking `../` traversal, symlink escapes, binary files, and `.env*` secret files (except `.env.example` / `.env.sample` / `.env.template`).
- **Origin allowlist (`src/tools/http-tool.ts`, `src/tools/browser-tools.ts`):** HTTP requests and Playwright browser navigations are restricted to explicitly allowed origins (`exploratory.allowedOrigins` and declared service URLs).
- **Local secret isolation:** `.env` and private `projects/*` manifests are gitignored by default.

> **Note:** `preflight`, `deterministic`, and `services` commands declared in your local `projects/<name>.yaml` execute with your local user permissions (just like running `npm test` or `npm run dev` directly). Treat project manifests as trusted local configuration.

## Reporting a Vulnerability

If you discover a security vulnerability (for example, a path-jail escape, `.env` leak, origin-allowlist bypass, or command-injection bug):

1. **Do not open a public GitHub issue.**
2. Report it privately using GitHub's **Security → Advisories → Report a vulnerability** flow on https://github.com/groots/PA-AI-Testing-Harness/security/advisories.
3. Include a clear description, reproduction steps, and the affected version/commit if known.

We will acknowledge receipt promptly and work with you on a fix before public disclosure.
