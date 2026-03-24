---
name: todoist-cli
description: Standalone JSON-first Todoist CLI for agent task, project, section, and user workflows.
---

# todoist-cli

`todoist-cli` is a standalone JSON-first Todoist CLI for inspecting and managing Todoist tasks, projects, sections, and user info. It returns compact agent-friendly JSON instead of Todoist's full raw payloads.

## Pattern

```bash
todoist-cli '{"intent":"tasks.list","filter":"today"}'
todoist-cli '{"intent":"projects.create","name":"Planning"}'
printf '%s' '{"intent":"tasks.close","ids":["123","456"]}' | todoist-cli
```

## Supported intents

`user.get`, `projects.list`, `projects.get`, `projects.create`, `projects.update`, `projects.delete`, `sections.list`, `sections.create`, `tasks.list`, `tasks.get`, `tasks.create`, `tasks.update`, `tasks.close`, `tasks.reopen`, `tasks.delete`

## Notes

- Requires `TODOIST_API_KEY`.
- Operational output is always JSON.
- Success and failure use structured envelopes.
- Read responses are compact and token-efficient.
- Use it for Todoist inspection and management in agent workflows.
