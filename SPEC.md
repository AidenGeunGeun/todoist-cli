# todoist-cli spec

## Intent

Build a portable, minimal Todoist CLI for agent use inside this monorepo.

This tool is not a human-oriented shell app. It is a machine-facing adapter that:

- accepts JSON input as the first argument or via stdin
- emits JSON output for operational success and failure cases
- loads `TODOIST_API_KEY` from the package's own `.env` file when present
- does not depend on the caller's cwd for configuration discovery
- keeps the runtime lightweight and easy to move between machines

## Product constraints

- Primary user is other agents, not a person typing flags manually.
- Portability matters more than breadth. Prefer a small, stable surface.
- Keep the runtime dependency-free if possible. Use native `fetch` in Node 18+.
- Match the repo's existing tool style, especially `packages/exa-cli` and the JSON-first mode of `packages/code-intel`.
- Avoid Todoist features that are not needed for task/project management.

## Package layout

Create a new workspace package at `packages/todoist-cli` with these files:

- `packages/todoist-cli/cli.ts`
- `packages/todoist-cli/package.json`
- `packages/todoist-cli/tsconfig.json`
- `packages/todoist-cli/README.md`
- `packages/todoist-cli/AGENTS.md`
- `packages/todoist-cli/.env.example`
- `packages/todoist-cli/LICENSE`
- `packages/todoist-cli/skill/SKILL.md`
- `packages/todoist-cli/test/cli.test.ts`

Also update the tracked OpenCode skill copy:

- `config/opencode/skill/todoist-cli/SKILL.md`

The package skill and tracked config skill should say the same thing.

## Architecture

Use a single-file CLI implementation in `packages/todoist-cli/cli.ts` unless there is a compelling reason to split it.

Organize the file into sections similar to `exa-cli`:

1. env loading
2. types
3. input parsing and validation
4. Todoist HTTP client helpers
5. intent execution
6. output envelopes
7. CLI entrypoint and help/version

Prefer named exports for pure helpers so tests can import them.

## Environment loading

Implement package-local `.env` loading exactly for portability:

- resolve the module directory from `import.meta.url`
- if running from `dist/`, treat the package root as `dist/..`
- look for `.env` in the package root only
- if the file exists, load simple `KEY=value` pairs
- do not override variables already present in `process.env`
- do not read `.env` from the caller's cwd

This should mirror the approach already used in `packages/exa-cli/cli.ts`.

Required env var:

- `TODOIST_API_KEY`

## Todoist API target

Use the current Todoist REST base:

- base URL: `https://api.todoist.com/api/v1/`

Auth:

- header: `Authorization: Bearer <TODOIST_API_KEY>`

Default request rules:

- `Content-Type: application/json` for requests with bodies
- timeout around 15 seconds per request
- parse JSON responses when present
- handle empty success responses for close/delete style endpoints

## CLI contract

The CLI should prefer one JSON object that contains an `intent` field.

Examples:

```bash
todoist-cli '{"intent":"tasks.list","filter":"today"}'
todoist-cli '{"intent":"tasks.create","content":"Book dentist","priority":4}'
printf '%s' '{"intent":"tasks.close","id":"123456789"}' | todoist-cli
```

Support:

- `todoist-cli --help`
- `todoist-cli --version`
- JSON input via first arg or stdin

No human-text operational mode is needed. Do not add `--json`; output is already JSON.

## Supported intents

Keep the surface minimal but sufficient for an agent to inspect and manage the user's Todoist.

### `user.get`

- maps to `GET /api/v1/user`
- no additional fields

### `projects.list`

- maps to `GET /api/v1/projects`
- optional input: `cursor`, `limit`

### `projects.get`

- maps to `GET /api/v1/projects/{id}`
- required input: `id`

### `projects.create`

- maps to `POST /api/v1/projects`
- required input: `name`
- optional input: `parentId`, `color`, `isFavorite`, `viewStyle`, `workspaceId`

### `projects.update`

- maps to `POST /api/v1/projects/{id}`
- required input: `id`
- optional input: `name`, `color`, `isFavorite`, `viewStyle`

### `projects.delete`

- maps to `DELETE /api/v1/projects/{id}`
- required input: `id`

### `sections.list`

- maps to `GET /api/v1/sections`
- optional input: `projectId`, `cursor`, `limit`

### `sections.create`

- maps to `POST /api/v1/sections`
- required input: `name`, `projectId`
- optional input: `order`

### `tasks.list`

Two modes under one intent:

- if `filter` is present, call `GET /api/v1/tasks/filter`
- otherwise call `GET /api/v1/tasks`

Supported input fields:

- `filter`
- `lang`
- `projectId`
- `sectionId`
- `parentId`
- `label`
- `ids` as `string[]`
- `cursor`
- `limit`

### `tasks.get`

- maps to `GET /api/v1/tasks/{id}`
- required input: `id`

### `tasks.create`

- maps to `POST /api/v1/tasks`
- required input: `content`
- optional input:
  - `description`
  - `projectId`
  - `sectionId`
  - `parentId`
  - `order`
  - `labels`
  - `priority`
  - `assigneeId`
  - `dueString`
  - `dueDate`
  - `dueDatetime`
  - `dueLang`
  - `deadlineDate`
  - `deadlineLang`
  - `duration`
  - `durationUnit`
  - `isUncompletable`

### `tasks.update`

- maps to `POST /api/v1/tasks/{id}`
- required input: `id`
- optional input: same mutable fields as `tasks.create`, minus project/section reassignment if unsupported by the API helper logic

If Todoist allows these fields in update, pass through the documented update-safe fields only.

### `tasks.close`

Support both:

- single: `{"intent":"tasks.close","id":"..."}`
- batch: `{"intent":"tasks.close","ids":["...","..."]}`

Implementation:

- call `POST /api/v1/tasks/{id}/close`
- for batch mode, execute sequentially and return per-id results

### `tasks.reopen`

- maps to `POST /api/v1/tasks/{id}/reopen`
- required input: `id`

### `tasks.delete`

- maps to `DELETE /api/v1/tasks/{id}`
- required input: `id`

## Explicit non-goals

Do not implement these in the first version unless required to satisfy tests or docs consistency:

- labels endpoints
- comments endpoints
- natural-language shell flags like `add-task --content ...`
- text formatting output
- Sync API integration
- OAuth flows
- local state, caching, or offline sync

## Input validation

Validation should be simple and explicit.

Requirements:

- reject non-object JSON
- reject missing or unknown `intent`
- reject missing required fields per intent
- reject `tasks.close` when neither `id` nor non-empty `ids` is present
- reject `tasks.close` when both `id` and `ids` are present
- reject impossible combos where practical, such as both `dueDate` and `dueDatetime` together when the API expects one-or-the-other
- keep validation lightweight; do not bring in a schema library

Use small type guards and clear error messages.

## Output contract

For operational commands, emit exactly one JSON object.

Success envelope:

```json
{
  "ok": true,
  "intent": "tasks.list",
  "data": {},
  "meta": {
    "requestCount": 1
  }
}
```

Failure envelope:

```json
{
  "ok": false,
  "intent": "tasks.create",
  "error": {
    "code": "validation_error",
    "message": "Missing required field: content"
  }
}
```

Rules:

- include `intent` when it is known
- include `meta.requestCount` so batch close can report how many API calls were made
- for Todoist HTTP failures, include `error.status` when available
- use stable error codes such as `validation_error`, `auth_error`, `api_error`, and `network_error`
- exit code `0` on success, `1` on failure
- do not mix human prose into JSON output

Prefer printing the success envelope to stdout and the failure envelope to stderr.

## HTTP client behavior

Implement a small internal request helper that:

- builds URLs with query params
- sends Bearer auth
- applies timeout with `AbortSignal.timeout(...)`
- parses JSON when the response has a body
- tolerates empty bodies for close/delete operations
- converts Todoist error responses into the failure envelope shape

Be careful with Todoist list endpoints that return paginated objects like:

```json
{
  "results": [],
  "nextCursor": null
}
```

Return the upstream payload in `data` without lossy reshaping.

## Tests

Add a focused test suite in `packages/todoist-cli/test/cli.test.ts` using Vitest.

Cover at least:

- parsing JSON from argv
- parsing JSON from stdin-facing helper if practical
- package-local `.env` path resolution helper behavior
- missing `TODOIST_API_KEY` error path
- unknown intent validation
- required-field validation for representative intents
- `tasks.list` choosing `/tasks/filter` when `filter` is provided
- `tasks.create` request body mapping
- `tasks.close` single mode
- `tasks.close` batch mode with per-id results and correct `requestCount`
- empty-body success handling for close/delete endpoints
- Todoist HTTP error mapping into structured error output

The tests should not hit the real Todoist API. Mock `fetch`.

## Docs

### README

Document:

- what the tool is for
- why it is JSON-first and agent-oriented
- install/build steps
- package-local `.env` behavior for portability
- supported intents
- JSON examples
- success/error envelope examples

### AGENTS.md

Follow the style of nearby packages. Capture:

- overview
- setup/build/test commands
- code style
- single-file architecture note
- env-loading portability rule
- JSON-only operational contract

### Skill

Rewrite the Todoist skill to match the real package, not the old `@doist/todoist-ai` wrapper idea.

The skill should:

- describe `todoist-cli` as a standalone JSON-first Todoist CLI
- show the one-argument JSON pattern
- list the supported intents
- emphasize that it is for task/project inspection and management
- mention `TODOIST_API_KEY`
- stay concise and agent-friendly

Keep these files aligned:

- `packages/todoist-cli/skill/SKILL.md`
- `config/opencode/skill/todoist-cli/SKILL.md`

## Package metadata

Use conventions matching sibling packages.

Requirements:

- package name: `@opencode/todoist-cli`
- bin name: `todoist-cli`
- Node engine: `>=18.0.0`
- runtime: ESM
- `build`, `typecheck`, `clean`, and `test` scripts
- include `dist/` and `skill/` in published files; include docs that make sense

Runtime deps should stay empty unless absolutely necessary.

## Verification

Run and report these, scoped to the new package where possible:

- `npm run build --workspace=packages/todoist-cli`
- `npm run typecheck --workspace=packages/todoist-cli`
- `npm run test --workspace=packages/todoist-cli`

Also verify:

- `node packages/todoist-cli/dist/cli.js --help`
- one mocked/manual JSON invocation path if possible without using real credentials

Do not read any real `.env` files or print secret values.

## Acceptance criteria

- New workspace package `packages/todoist-cli` exists and builds.
- Tool accepts a single JSON object via argv or stdin.
- Tool always emits structured JSON for operational success/failure.
- Tool loads `TODOIST_API_KEY` from its own package `.env` path, not the caller cwd.
- Minimal supported intents work as specified for tasks, projects, sections, and user info.
- Batch task close works and returns per-id results.
- No runtime dependency is required.
- Tests cover the critical request-routing and error-handling behavior.
- Package docs and tracked skill docs are present and aligned.
