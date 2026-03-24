# todoist-cli

`todoist-cli` is a minimal Todoist adapter for agents in this monorepo. It accepts one JSON object, performs a Todoist REST API call, and emits one compact JSON envelope for operational success or failure.

## Why JSON-first

- Agent callers can pass one payload via argv or stdin without shell-flag parsing.
- Operational output is always structured JSON.
- Responses are compacted into agent-friendly shapes instead of passing Todoist's raw payloads through.
- The runtime stays portable and dependency-free by using native `fetch` and package-local `.env` loading.

## Install and build

```bash
npm install
npm run build --workspace=packages/todoist-cli
```

## Environment

The CLI loads `TODOIST_API_KEY` from `packages/todoist-cli/.env` when present. It resolves that path from `import.meta.url`, so it does not depend on the caller's current working directory.

Example `packages/todoist-cli/.env`:

```bash
TODOIST_API_KEY=your_todoist_api_key
```

Variables already present in `process.env` win over values from `.env`.

## Usage

```bash
todoist-cli '{"intent":"tasks.list","filter":"today"}'
todoist-cli '{"intent":"tasks.create","content":"Book dentist","priority":4}'
printf '%s' '{"intent":"tasks.close","ids":["123","456"]}' | todoist-cli
```

Also supported:

```bash
todoist-cli --help
todoist-cli --version
```

## Supported intents

- `user.get`
- `projects.list`
- `projects.get`
- `projects.create`
- `projects.update`
- `projects.delete`
- `sections.list`
- `sections.create`
- `tasks.list`
- `tasks.get`
- `tasks.create`
- `tasks.update`
- `tasks.close`
- `tasks.reopen`
- `tasks.delete`

## Input notes

- `tasks.list` calls `/tasks/filter` when `filter` is present, otherwise `/tasks`.
- `tasks.close` accepts either `id` or non-empty `ids`.
- `tasks.create` and `tasks.update` reject `dueDate` with `dueDatetime` together.
- `tasks.update` only forwards update-safe Todoist fields.

## Success envelope

```json
{
  "ok": true,
  "intent": "tasks.list",
  "data": {
    "items": [],
    "count": 0,
    "nextCursor": null
  },
  "meta": {
    "requestCount": 1
  }
}
```

## Error envelope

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

HTTP failures include `error.status` when Todoist returns one. Batch `tasks.close` returns per-id results in `data.items` and reports the number of API calls in `meta.requestCount`.

## Output shape notes

- `user.get` returns a compact account summary instead of the full Todoist profile blob.
- `projects.list`, `sections.list`, and `tasks.list` return `{ items, count, nextCursor }`.
- `tasks.list` items are slimmer than `tasks.get` to reduce context usage on larger lists.
- `tasks.get`, `tasks.create`, and `tasks.update` return trimmed task objects with the fields agents usually need.
- Mutation acknowledgements include the target `id` when useful, for easier chaining.
- Auth-bearing response fields such as tokens and websocket URLs are redacted before output.

## Development

```bash
npm run build --workspace=packages/todoist-cli
npm run typecheck --workspace=packages/todoist-cli
npm run test --workspace=packages/todoist-cli
```
