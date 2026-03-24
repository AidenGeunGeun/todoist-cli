import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { pathToFileURL } from "url";
import { Readable } from "stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    executeIntent,
    loadPackageEnv,
    parseJsonInput,
    readStdin,
    isDirectExecution,
    resolveEnvPath,
    runCli,
    todoistRequest,
    validateInput,
} from "../cli.js";

function createResponse(status: number, body?: unknown): Response {
    const text = body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body);
    return {
        ok: status >= 200 && status < 300,
        status,
        text: vi.fn().mockResolvedValue(text),
    } as unknown as Response;
}

function createWritableCapture(): { stream: { write: (chunk: string) => boolean }; chunks: string[] } {
    const chunks: string[] = [];
    return {
        stream: {
            write(chunk: string): boolean {
                chunks.push(chunk);
                return true;
            },
        },
        chunks,
    };
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe("input parsing", () => {
    it("parses JSON from argv input", () => {
        expect(parseJsonInput('{"intent":"user.get"}')).toEqual({ intent: "user.get" });
    });

    it("reads JSON from stdin helper", async () => {
        const stdin = Readable.from(['{"intent":"user.get"}']);
        await expect(readStdin(stdin)).resolves.toBe('{"intent":"user.get"}');
    });

    it("rejects unknown intents", () => {
        expect(() => validateInput({ intent: "tasks.nope" })).toThrowError("Unknown intent: tasks.nope");
    });

    it("requires representative fields", () => {
        expect(() => validateInput({ intent: "tasks.create" })).toThrowError("Missing required field: content");
    });
});

describe("env loading", () => {
    it("resolves package-local env path for src and dist modules", () => {
        expect(resolveEnvPath("file:///tmp/todoist-cli/cli.js")).toBe("/tmp/todoist-cli/.env");
        expect(resolveEnvPath("file:///tmp/todoist-cli/dist/cli.js")).toBe("/tmp/todoist-cli/.env");
    });

    it("loads only the package-local env file and does not override existing values", () => {
        const env: NodeJS.ProcessEnv = {
            TODOIST_API_KEY: "from-process",
        };
        const envFiles = new Map<string, string>([
            ["/tmp/pkg/.env", "TODOIST_API_KEY=from-package\nEXTRA=hello\n"],
            ["/tmp/caller/.env", "TODOIST_API_KEY=from-cwd\n"],
        ]);

        const loadedPath = loadPackageEnv(
            "file:///tmp/pkg/dist/cli.js",
            env,
            (path) => envFiles.has(path),
            (path) => envFiles.get(path) ?? "",
        );

        expect(loadedPath).toBe("/tmp/pkg/.env");
        expect(env.TODOIST_API_KEY).toBe("from-process");
        expect(env.EXTRA).toBe("hello");
        expect(envFiles.has("/tmp/caller/.env")).toBe(true);
    });
});

describe("request routing", () => {
    it("redacts auth-bearing fields from Todoist responses", async () => {
        const fetchImpl = vi.fn().mockResolvedValue(
            createResponse(200, {
                id: "user-1",
                full_name: "Aiden",
                email: "aiden@example.com",
                lang: "en",
                tz_info: { timezone: "Asia/Seoul" },
                token: "secret-token",
                websocket_url: "wss://example.test/socket",
                nested: {
                    access_token: "nested-secret",
                },
            }),
        );

        const result = await executeIntent(validateInput({ intent: "user.get" }), {
            apiKey: "token",
            fetchImpl,
        });

        expect(result.data).toEqual({
            id: "user-1",
            fullName: "Aiden",
            email: "aiden@example.com",
            lang: "en",
            timezone: "Asia/Seoul",
        });
    });

    it("routes tasks.list with filter to /tasks/filter", async () => {
        const fetchImpl = vi.fn().mockResolvedValue(
            createResponse(200, {
                results: [
                    {
                        id: "task-1",
                        content: "Review calendar",
                        description: "Longer detail that should stay out of list output",
                        priority: 4,
                        due: { date: "2026-03-24", string: "tomorrow", is_recurring: false },
                        checked: false,
                    },
                ],
                nextCursor: null,
            }),
        );

        const result = await executeIntent(
            validateInput({ intent: "tasks.list", filter: "today", lang: "en" }),
            { apiKey: "token", fetchImpl },
        );

        expect(fetchImpl).toHaveBeenCalledTimes(1);
        expect(fetchImpl.mock.calls[0]?.[0]).toBe(
            "https://api.todoist.com/api/v1/tasks/filter?query=today&lang=en",
        );
        expect(result.data).toEqual({
            items: [
                {
                    id: "task-1",
                    content: "Review calendar",
                    priority: 4,
                    due: { date: "2026-03-24", isRecurring: false },
                    completed: false,
                },
            ],
            count: 1,
            nextCursor: null,
        });
    });

    it("maps tasks.create body fields to Todoist snake_case", async () => {
        const fetchImpl = vi.fn().mockResolvedValue(createResponse(200, { id: "task-1" }));

        await executeIntent(
            validateInput({
                intent: "tasks.create",
                content: "Book dentist",
                projectId: "proj-1",
                sectionId: "sec-1",
                dueString: "tomorrow",
                duration: 30,
                durationUnit: "minute",
                isUncompletable: true,
            }),
            { apiKey: "token", fetchImpl },
        );

        const request = fetchImpl.mock.calls[0]?.[1] as RequestInit;
        expect(request.method).toBe("POST");
        expect(request.body).toBe(
            JSON.stringify({
                content: "Book dentist",
                project_id: "proj-1",
                section_id: "sec-1",
                due_string: "tomorrow",
                duration: 30,
                duration_unit: "minute",
                is_uncompletable: true,
            }),
        );
    });
});

describe("task closing", () => {
    it("supports tasks.close single mode", async () => {
        const fetchImpl = vi.fn().mockResolvedValue(createResponse(200));

        const result = await executeIntent(validateInput({ intent: "tasks.close", id: "123" }), {
            apiKey: "token",
            fetchImpl,
        });

        expect(fetchImpl.mock.calls[0]?.[0]).toBe("https://api.todoist.com/api/v1/tasks/123/close");
        expect(result).toEqual({
            ok: true,
            intent: "tasks.close",
            data: { id: "123", closed: true },
            meta: { requestCount: 1 },
        });
    });

    it("supports tasks.close batch mode with per-id results and requestCount", async () => {
        const fetchImpl = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(createResponse(200))
            .mockResolvedValueOnce(createResponse(500, { message: "boom" }))
            .mockResolvedValueOnce(createResponse(200, {}));

        const result = await executeIntent(validateInput({ intent: "tasks.close", ids: ["1", "2", "3"] }), {
            apiKey: "token",
            fetchImpl,
        });

        expect(fetchImpl).toHaveBeenCalledTimes(3);
        expect(result).toEqual({
            ok: true,
            intent: "tasks.close",
            data: {
                items: [
                    { id: "1", ok: true },
                    {
                        id: "2",
                        ok: false,
                        error: { code: "api_error", message: "boom", status: 500 },
                    },
                    { id: "3", ok: true },
                ],
                count: 3,
            },
            meta: { requestCount: 3 },
        });
    });
});

describe("http behavior", () => {
    it("returns structured JSON when no input is provided", async () => {
        const stdout = createWritableCapture();
        const stderr = createWritableCapture();

        const exitCode = await runCli([], {
            stdout: stdout.stream,
            stderr: stderr.stream,
            stdinIsTTY: true,
        });

        expect(exitCode).toBe(1);
        expect(stdout.chunks).toEqual([]);
        expect(JSON.parse(stderr.chunks.join(""))).toEqual({
            ok: false,
            error: {
                code: "validation_error",
                message: "Missing JSON input. Pass a single JSON object via argv or stdin.",
            },
        });
    });

    it("treats empty successful bodies as null", async () => {
        const fetchImpl = vi.fn().mockResolvedValue(createResponse(200));

        await expect(
            todoistRequest({ method: "DELETE", path: "/tasks/123", apiKey: "token", fetchImpl }),
        ).resolves.toBeNull();
    });

    it("maps Todoist HTTP errors into structured CLI output", async () => {
        const stdout = createWritableCapture();
        const stderr = createWritableCapture();
        const fetchImpl = vi.fn().mockResolvedValue(createResponse(401, { message: "Unauthorized" }));

        const exitCode = await runCli(['{"intent":"user.get"}'], {
            stdout: stdout.stream,
            stderr: stderr.stream,
            env: { TODOIST_API_KEY: "token" },
            fetchImpl,
            stdinIsTTY: true,
        });

        expect(exitCode).toBe(1);
        expect(stdout.chunks).toEqual([]);
        expect(JSON.parse(stderr.chunks.join(""))).toEqual({
            ok: false,
            intent: "user.get",
            error: {
                code: "auth_error",
                message: "Unauthorized",
                status: 401,
            },
        });
    });

    it("returns a structured error when TODOIST_API_KEY is missing", async () => {
        const stdout = createWritableCapture();
        const stderr = createWritableCapture();

        const exitCode = await runCli(['{"intent":"user.get"}'], {
            stdout: stdout.stream,
            stderr: stderr.stream,
            env: {},
            stdinIsTTY: true,
            moduleUrl: "file:///tmp/todoist-cli/dist/cli.js",
        });

        expect(exitCode).toBe(1);
        expect(stdout.chunks).toEqual([]);
        expect(JSON.parse(stderr.chunks.join(""))).toEqual({
            ok: false,
            intent: "user.get",
            error: {
                code: "auth_error",
                message: "Missing required environment variable: TODOIST_API_KEY",
            },
        });
    });
});

describe("entrypoint detection", () => {
    it("treats npm-style symlink entrypoints as direct execution", () => {
        const tempRoot = mkdtempSync(join(tmpdir(), "todoist-cli-entry-"));
        const targetPath = join(tempRoot, "dist", "cli.js");
        const symlinkPath = join(tempRoot, "bin", "todoist-cli");

        try {
            mkdirSync(join(tempRoot, "dist"), { recursive: true });
            mkdirSync(join(tempRoot, "bin"), { recursive: true });
            writeFileSync(targetPath, "#!/usr/bin/env node\n", "utf-8");
            symlinkSync(targetPath, symlinkPath);

            expect(isDirectExecution(pathToFileURL(targetPath).href, symlinkPath)).toBe(true);
        } finally {
            rmSync(tempRoot, { recursive: true, force: true });
        }
    });
});
