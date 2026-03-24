# AGENTS.md - todoist-cli

## Overview

`todoist-cli` is a standalone JSON-first Todoist CLI for agents. It accepts one JSON object by argv or stdin, calls the Todoist REST API, and emits one JSON envelope for operational success or failure.

## Setup

```bash
npm install
npm run build --workspace=packages/todoist-cli
```

## Commands

```bash
npm run build --workspace=packages/todoist-cli
npm run typecheck --workspace=packages/todoist-cli
npm run clean --workspace=packages/todoist-cli
npm run test --workspace=packages/todoist-cli
```

## Code Style

- TypeScript strict mode, ESM with Node16 resolution.
- Keep the runtime dependency-free unless the spec changes.
- Use named exports only.
- Keep validation small and explicit; do not add a schema library.
- Preserve JSON-only operational output.

## Architecture

```text
cli.ts              # env loading, validation, HTTP client, intent routing, output envelopes, CLI entry
test/cli.test.ts    # focused Vitest coverage with mocked fetch
skill/SKILL.md      # packaged OpenCode skill copy
```

- Keep `cli.ts` single-file unless complexity clearly justifies a split.
- Organize it in this order: env loading, types, parsing and validation, HTTP helpers, intent execution, output envelopes, CLI entry.

## Portability Rule

- Resolve the package root from `import.meta.url`.
- If running from `dist/`, use `dist/..` as the package root.
- Load `.env` only from the package root.
- Never depend on the caller's current working directory for config discovery.

## JSON Contract

- Accept one JSON object with an `intent` field via argv or stdin.
- Emit exactly one JSON object for operational success or failure.
- Return compact, normalized response shapes instead of raw Todoist payloads.
- Include `meta.requestCount` on success.
- Human-friendly subcommands or mixed text output are out of scope.

## Skill

Keep `skill/SKILL.md` aligned with `config/opencode/skill/todoist-cli/SKILL.md`.
