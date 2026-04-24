<div align="center">

<img src=".github/assets/hero.png" alt="todoist-cli hero" width="100%">

# todoist-cli

**Todoist, shaped for AI agents.**

[![npm version](https://img.shields.io/npm/v/%40skybluejacket%2Ftodoist-cli?color=369eff&labelColor=black&style=flat-square)](https://www.npmjs.com/package/@skybluejacket/todoist-cli)
[![License](https://img.shields.io/badge/license-MIT-white?labelColor=black&style=flat-square)](LICENSE)

</div>

One JSON in, one compact JSON envelope out.
The Todoist REST API, stripped of noise and trimmed for agent context windows.

---

## Install in 30 seconds

```bash
npm install -g @skybluejacket/todoist-cli
export TODOIST_API_KEY=your-token-here
todoist-cli '{"intent":"tasks.list","filter":"today"}'
```

Grab a token from **Todoist → Settings → Integrations → Developer**.

---

## Why JSON-first

Todoist's raw REST payloads are rich — too rich for an LLM context window. `todoist-cli` rewraps every read response into a slim, agent-friendly shape and returns structured success/error envelopes so agents never parse HTTP status codes or drift on schema shape.

- Single JSON payload in, single JSON envelope out.
- Read responses are trimmed to the fields agents actually use.
- Auth-bearing fields (tokens, websocket URLs) are redacted before output.
- Zero runtime dependencies — native `fetch`, package-local `.env`.

---

## Usage

```bash
# List today's tasks
todoist-cli '{"intent":"tasks.list","filter":"today"}'

# Create a high-priority task
todoist-cli '{"intent":"tasks.create","content":"Book dentist","priority":4}'

# Batch-close multiple tasks via stdin
printf '%s' '{"intent":"tasks.close","ids":["123","456"]}' | todoist-cli

todoist-cli --help
todoist-cli --version
```

---

## Supported Intents

| Category | Intents |
|:---------|:--------|
| **User** | `user.get` |
| **Projects** | `projects.list`, `projects.get`, `projects.create`, `projects.update`, `projects.delete` |
| **Sections** | `sections.list`, `sections.create` |
| **Tasks** | `tasks.list`, `tasks.get`, `tasks.create`, `tasks.update`, `tasks.close`, `tasks.reopen`, `tasks.delete` |

Input notes:

- `tasks.list` hits `/tasks/filter` when `filter` is set, otherwise `/tasks`.
- `tasks.close` accepts either `id` or a non-empty `ids` array.
- `tasks.create` / `tasks.update` reject `dueDate` and `dueDatetime` together.
- `tasks.update` only forwards update-safe fields.

---

## Envelopes

**Success:**

```json
{
  "ok": true,
  "intent": "tasks.list",
  "data": {"items": [], "count": 0, "nextCursor": null},
  "meta": {"requestCount": 1}
}
```

**Error:**

```json
{
  "ok": false,
  "intent": "tasks.create",
  "error": {"code": "validation_error", "message": "Missing required field: content"}
}
```

HTTP failures attach `error.status` when Todoist returns one. Batch `tasks.close` returns per-id results in `data.items` and reports the number of API calls in `meta.requestCount`.

---

## Output Shape Notes

- `user.get` returns a compact account summary, not the full Todoist profile blob.
- `projects.list`, `sections.list`, and `tasks.list` return `{ items, count, nextCursor }`.
- `tasks.list` items are slimmer than `tasks.get` to keep larger lists cheap.
- `tasks.get`, `tasks.create`, and `tasks.update` return trimmed task objects with the fields agents usually need.
- Mutation acknowledgements include the target `id` for easier chaining.

---

## Environment

`TODOIST_API_KEY` is loaded from the process environment first, then from a package-local `.env` at `packages/todoist-cli/.env`. The `.env` path is resolved from `import.meta.url`, so it doesn't depend on the caller's cwd.

---

## Agent Integration

An OCO skill is included at `skill/SKILL.md`.

```bash
mkdir -p ~/.config/oco/skills/todoist-cli
cp skill/SKILL.md ~/.config/oco/skills/todoist-cli/SKILL.md
```

---

## Build From Source

```bash
git clone https://github.com/AidenGeunGeun/todoist-cli.git
cd todoist-cli && npm install && npm run build
```

## License

MIT
