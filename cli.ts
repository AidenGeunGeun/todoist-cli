#!/usr/bin/env node

import { existsSync, readFileSync, realpathSync } from "fs";
import { basename, dirname, join, resolve } from "path";
import { fileURLToPath } from "url";

export const TODOIST_API_BASE_URL = "https://api.todoist.com/api/v1";
export const REQUEST_TIMEOUT_MS = 15_000;

export const SUPPORTED_INTENTS = [
    "user.get",
    "projects.list",
    "projects.get",
    "projects.create",
    "projects.update",
    "projects.delete",
    "sections.list",
    "sections.create",
    "tasks.list",
    "tasks.get",
    "tasks.create",
    "tasks.update",
    "tasks.close",
    "tasks.reopen",
    "tasks.delete",
] as const;

export type TodoistIntent = (typeof SUPPORTED_INTENTS)[number];
export type TodoistErrorCode = "validation_error" | "auth_error" | "api_error" | "network_error";

export interface TodoistInput {
    intent: TodoistIntent;
    [key: string]: unknown;
}

export interface TodoistErrorPayload {
    code: TodoistErrorCode;
    message: string;
    status?: number;
}

export interface TodoistSuccessEnvelope {
    ok: true;
    intent: TodoistIntent;
    data: unknown;
    meta: {
        requestCount: number;
    };
}

export interface TodoistFailureEnvelope {
    ok: false;
    intent?: string;
    error: TodoistErrorPayload;
}

export interface BatchCloseResult {
    id: string;
    ok: boolean;
    data?: unknown;
    error?: TodoistErrorPayload;
}

export interface RequestOptions {
    method: "GET" | "POST" | "DELETE";
    path: string;
    apiKey: string;
    fetchImpl?: typeof fetch;
    query?: Record<string, string | number | boolean | undefined>;
    body?: Record<string, unknown>;
}

export interface RunCliOptions {
    stdin?: NodeJS.ReadableStream;
    stdinIsTTY?: boolean;
    stdout?: Pick<NodeJS.WriteStream, "write">;
    stderr?: Pick<NodeJS.WriteStream, "write">;
    env?: NodeJS.ProcessEnv;
    fetchImpl?: typeof fetch;
    moduleUrl?: string;
}

const REDACTED_RESPONSE_KEYS = new Set([
    "token",
    "access_token",
    "accessToken",
    "refresh_token",
    "refreshToken",
    "websocket_url",
    "websocketUrl",
]);

export class TodoistCliError extends Error {
    code: TodoistErrorCode;
    status?: number;
    intent?: string;

    constructor(code: TodoistErrorCode, message: string, options: { status?: number; intent?: string } = {}) {
        super(message);
        this.name = "TodoistCliError";
        this.code = code;
        this.status = options.status;
        this.intent = options.intent;
    }
}

// 1. env loading

export function resolvePackageRoot(moduleUrl: string): string {
    const moduleDir = dirname(fileURLToPath(moduleUrl));
    return basename(moduleDir) === "dist" ? join(moduleDir, "..") : moduleDir;
}

export function resolveEnvPath(moduleUrl: string): string {
    return join(resolvePackageRoot(moduleUrl), ".env");
}

export function parseEnvLines(content: string): Record<string, string> {
    const values: Record<string, string> = {};
    for (const line of content.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) {
            continue;
        }

        const separatorIndex = trimmed.indexOf("=");
        if (separatorIndex === -1) {
            continue;
        }

        const key = trimmed.slice(0, separatorIndex).trim();
        const value = trimmed.slice(separatorIndex + 1).trim().replace(/^["']|["']$/g, "");
        values[key] = value;
    }

    return values;
}

export function loadPackageEnv(
    moduleUrl: string,
    env: NodeJS.ProcessEnv = process.env,
    fileExists: (path: string) => boolean = existsSync,
    readFile: (path: string, encoding: BufferEncoding) => string = readFileSync,
): string | null {
    const envPath = resolveEnvPath(moduleUrl);
    if (!fileExists(envPath)) {
        return null;
    }

    const values = parseEnvLines(readFile(envPath, "utf-8"));
    for (const [key, value] of Object.entries(values)) {
        if (!(key in env)) {
            env[key] = value;
        }
    }

    return envPath;
}

// 2. types

const PROJECT_CREATE_FIELDS = {
    name: "name",
    parentId: "parent_id",
    color: "color",
    isFavorite: "is_favorite",
    viewStyle: "view_style",
    workspaceId: "workspace_id",
} as const;

const PROJECT_UPDATE_FIELDS = {
    name: "name",
    color: "color",
    isFavorite: "is_favorite",
    viewStyle: "view_style",
} as const;

const SECTION_CREATE_FIELDS = {
    name: "name",
    projectId: "project_id",
    order: "order",
} as const;

const TASK_CREATE_FIELDS = {
    content: "content",
    description: "description",
    projectId: "project_id",
    sectionId: "section_id",
    parentId: "parent_id",
    order: "order",
    labels: "labels",
    priority: "priority",
    assigneeId: "assignee_id",
    dueString: "due_string",
    dueDate: "due_date",
    dueDatetime: "due_datetime",
    dueLang: "due_lang",
    deadlineDate: "deadline_date",
    deadlineLang: "deadline_lang",
    duration: "duration",
    durationUnit: "duration_unit",
    isUncompletable: "is_uncompletable",
} as const;

const TASK_UPDATE_FIELDS = {
    content: "content",
    description: "description",
    labels: "labels",
    priority: "priority",
    assigneeId: "assignee_id",
    dueString: "due_string",
    dueDate: "due_date",
    dueDatetime: "due_datetime",
    dueLang: "due_lang",
    deadlineDate: "deadline_date",
    deadlineLang: "deadline_lang",
    duration: "duration",
    durationUnit: "duration_unit",
} as const;

const TASK_UPDATE_UNSUPPORTED_FIELDS = ["projectId", "sectionId"];

// 3. input parsing and validation

export function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isSupportedIntent(value: string): value is TodoistIntent {
    return (SUPPORTED_INTENTS as readonly string[]).includes(value);
}

export function parseJsonInput(raw: string): Record<string, unknown> {
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new TodoistCliError("validation_error", `Invalid JSON input: ${message}`);
    }

    if (!isRecord(parsed)) {
        throw new TodoistCliError("validation_error", "Input must be a JSON object");
    }

    return parsed;
}

export async function readStdin(stream: NodeJS.ReadableStream = process.stdin): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks).toString("utf-8").trim();
}

export function validateInput(raw: Record<string, unknown>): TodoistInput {
    const rawIntent = raw.intent;
    if (typeof rawIntent !== "string" || !rawIntent.trim()) {
        throw new TodoistCliError("validation_error", "Missing required field: intent");
    }

    if (!isSupportedIntent(rawIntent)) {
        throw new TodoistCliError("validation_error", `Unknown intent: ${rawIntent}`, { intent: rawIntent });
    }

    switch (rawIntent) {
        case "projects.get":
        case "projects.delete":
        case "tasks.get":
        case "tasks.reopen":
        case "tasks.delete":
            requireStringField(raw, rawIntent, "id");
            break;
        case "projects.create":
            requireStringField(raw, rawIntent, "name");
            break;
        case "projects.update":
            requireStringField(raw, rawIntent, "id");
            break;
        case "sections.create":
            requireStringField(raw, rawIntent, "name");
            requireStringField(raw, rawIntent, "projectId");
            break;
        case "tasks.create":
            requireStringField(raw, rawIntent, "content");
            validateDueFields(raw, rawIntent);
            break;
        case "tasks.update":
            requireStringField(raw, rawIntent, "id");
            validateDueFields(raw, rawIntent);
            rejectUnsupportedFields(raw, rawIntent, TASK_UPDATE_UNSUPPORTED_FIELDS);
            break;
        case "tasks.close":
            validateCloseFields(raw, rawIntent);
            break;
        case "tasks.list":
            validateTaskListFields(raw, rawIntent);
            break;
        default:
            break;
    }

    validateCommonFieldTypes(raw, rawIntent);

    return raw as TodoistInput;
}

export function requireStringField(input: Record<string, unknown>, intent: string, field: string): string {
    const value = input[field];
    if (typeof value !== "string" || !value.trim()) {
        throw new TodoistCliError("validation_error", `Missing required field: ${field}`, { intent });
    }
    return value;
}

export function validateDueFields(input: Record<string, unknown>, intent: string): void {
    if (input.dueDate !== undefined && input.dueDatetime !== undefined) {
        throw new TodoistCliError(
            "validation_error",
            "Fields dueDate and dueDatetime cannot both be set",
            { intent },
        );
    }
}

export function validateCloseFields(input: Record<string, unknown>, intent: string): void {
    const hasId = typeof input.id === "string" && input.id.trim().length > 0;
    const hasIds = Array.isArray(input.ids) && input.ids.length > 0;

    if (hasId && hasIds) {
        throw new TodoistCliError("validation_error", "Provide either id or ids, not both", { intent });
    }

    if (!hasId && !hasIds) {
        throw new TodoistCliError("validation_error", "tasks.close requires id or non-empty ids", { intent });
    }

    if (input.ids !== undefined) {
        requireStringArray(input, intent, "ids", true);
    }
}

export function validateTaskListFields(input: Record<string, unknown>, intent: string): void {
    if (input.filter !== undefined && (typeof input.filter !== "string" || !input.filter.trim())) {
        throw new TodoistCliError("validation_error", "Field filter must be a non-empty string", { intent });
    }

    if (input.ids !== undefined) {
        requireStringArray(input, intent, "ids", true);
    }
}

export function validateCommonFieldTypes(input: Record<string, unknown>, intent: string): void {
    const stringFields = [
        "id",
        "name",
        "cursor",
        "filter",
        "lang",
        "projectId",
        "sectionId",
        "parentId",
        "label",
        "color",
        "viewStyle",
        "workspaceId",
        "content",
        "description",
        "assigneeId",
        "dueString",
        "dueDate",
        "dueDatetime",
        "dueLang",
        "deadlineDate",
        "deadlineLang",
        "durationUnit",
    ];
    const numberFields = ["limit", "order", "priority", "duration"];
    const booleanFields = ["isFavorite", "isUncompletable"];

    for (const field of stringFields) {
        const value = input[field];
        if (value !== undefined && typeof value !== "string") {
            throw new TodoistCliError("validation_error", `Field ${field} must be a string`, { intent });
        }
    }

    for (const field of numberFields) {
        const value = input[field];
        if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value))) {
            throw new TodoistCliError("validation_error", `Field ${field} must be a finite number`, { intent });
        }
    }

    for (const field of booleanFields) {
        const value = input[field];
        if (value !== undefined && typeof value !== "boolean") {
            throw new TodoistCliError("validation_error", `Field ${field} must be a boolean`, { intent });
        }
    }

    if (input.labels !== undefined) {
        requireStringArray(input, intent, "labels", false);
    }
}

export function requireStringArray(
    input: Record<string, unknown>,
    intent: string,
    field: string,
    requireNonEmpty: boolean,
): string[] {
    const value = input[field];
    if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item.trim())) {
        throw new TodoistCliError("validation_error", `Field ${field} must be an array of non-empty strings`, {
            intent,
        });
    }

    if (requireNonEmpty && value.length === 0) {
        throw new TodoistCliError("validation_error", `Field ${field} must be a non-empty array`, {
            intent,
        });
    }

    return value;
}

export function rejectUnsupportedFields(input: Record<string, unknown>, intent: string, fields: string[]): void {
    const unsupported = fields.filter((field) => input[field] !== undefined);
    if (unsupported.length > 0) {
        throw new TodoistCliError(
            "validation_error",
            `Unsupported fields for ${intent}: ${unsupported.join(", ")}`,
            { intent },
        );
    }
}

export async function resolveRawInput(
    args: string[],
    stream: NodeJS.ReadableStream = process.stdin,
    stdinIsTTY = process.stdin.isTTY ?? false,
): Promise<string | null> {
    if (args.length > 0) {
        return args[0] ?? null;
    }

    if (!stdinIsTTY) {
        const stdin = await readStdin(stream);
        if (stdin.length > 0) {
            return stdin;
        }
    }

    return null;
}

// 4. Todoist HTTP client helpers

export function getTodoistApiKey(env: NodeJS.ProcessEnv = process.env): string {
    const apiKey = env.TODOIST_API_KEY;
    if (!apiKey) {
        throw new TodoistCliError("auth_error", "Missing required environment variable: TODOIST_API_KEY");
    }
    return apiKey;
}

export function buildUrl(path: string, query: Record<string, string | number | boolean | undefined> = {}): string {
    const url = new URL(path.replace(/^\//, ""), `${TODOIST_API_BASE_URL}/`);
    for (const [key, value] of Object.entries(query)) {
        if (value !== undefined) {
            url.searchParams.set(key, String(value));
        }
    }
    return url.toString();
}

export function mapFields(
    input: Record<string, unknown>,
    fieldMap: Record<string, string>,
): Record<string, unknown> {
    const body: Record<string, unknown> = {};
    for (const [inputField, outputField] of Object.entries(fieldMap)) {
        const value = input[inputField];
        if (value !== undefined) {
            body[outputField] = value;
        }
    }
    return body;
}

export function parseResponseBody(text: string): unknown {
    const trimmed = text.trim();
    if (!trimmed) {
        return null;
    }

    try {
        return JSON.parse(trimmed);
    } catch {
        return trimmed;
    }
}

export function extractErrorMessage(payload: unknown, status: number): string {
    if (typeof payload === "string" && payload.trim()) {
        return payload;
    }

    if (isRecord(payload)) {
        for (const key of ["message", "error", "detail"]) {
            const value = payload[key];
            if (typeof value === "string" && value.trim()) {
                return value;
            }
        }
    }

    return `Todoist API request failed with status ${status}`;
}

export function normalizeError(error: unknown, intent?: string): TodoistCliError {
    if (error instanceof TodoistCliError) {
        if (!error.intent && intent) {
            error.intent = intent;
        }
        return error;
    }

    if (error instanceof Error && error.name === "AbortError") {
        return new TodoistCliError("network_error", "Todoist API request timed out", { intent });
    }

    if (error instanceof Error) {
        return new TodoistCliError("network_error", error.message || "Todoist API request failed", { intent });
    }

    return new TodoistCliError("api_error", "Unexpected error", { intent });
}

export async function todoistRequest(options: RequestOptions): Promise<unknown> {
    const fetchImpl = options.fetchImpl ?? fetch;
    const url = buildUrl(options.path, options.query);

    let response: Response;
    try {
        response = await fetchImpl(url, {
            method: options.method,
            headers: {
                Authorization: `Bearer ${options.apiKey}`,
                ...(options.body ? { "Content-Type": "application/json" } : {}),
            },
            body: options.body ? JSON.stringify(options.body) : undefined,
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
    } catch (error) {
        throw normalizeError(error);
    }

    const payload = parseResponseBody(await response.text());
    if (!response.ok) {
        throw new TodoistCliError(
            response.status === 401 || response.status === 403 ? "auth_error" : "api_error",
            extractErrorMessage(payload, response.status),
            { status: response.status },
        );
    }

    return payload;
}

// 5. intent execution

export async function executeIntent(
    input: TodoistInput,
    options: { apiKey: string; fetchImpl?: typeof fetch },
): Promise<TodoistSuccessEnvelope> {
    switch (input.intent) {
        case "user.get":
            return createSuccessEnvelope(
                input.intent,
                await todoistRequest({ method: "GET", path: "/user", apiKey: options.apiKey, fetchImpl: options.fetchImpl }),
            );
        case "projects.list":
            return createSuccessEnvelope(
                input.intent,
                await todoistRequest({
                    method: "GET",
                    path: "/projects",
                    apiKey: options.apiKey,
                    fetchImpl: options.fetchImpl,
                    query: buildProjectListQuery(input),
                }),
            );
        case "projects.get":
            return createSuccessEnvelope(
                input.intent,
                await todoistRequest({
                    method: "GET",
                    path: `/projects/${encodeURIComponent(requireStringField(input, input.intent, "id"))}`,
                    apiKey: options.apiKey,
                    fetchImpl: options.fetchImpl,
                }),
            );
        case "projects.create":
            return createSuccessEnvelope(
                input.intent,
                await todoistRequest({
                    method: "POST",
                    path: "/projects",
                    apiKey: options.apiKey,
                    fetchImpl: options.fetchImpl,
                    body: mapFields(input, PROJECT_CREATE_FIELDS),
                }),
            );
        case "projects.update":
            return createSuccessEnvelope(
                input.intent,
                await todoistRequest({
                    method: "POST",
                    path: `/projects/${encodeURIComponent(requireStringField(input, input.intent, "id"))}`,
                    apiKey: options.apiKey,
                    fetchImpl: options.fetchImpl,
                    body: mapFields(input, PROJECT_UPDATE_FIELDS),
                }),
            );
        case "projects.delete":
            {
                const id = requireStringField(input, input.intent, "id");
            return createSuccessEnvelope(
                input.intent,
                pruneValue({
                    id,
                    deleted: true,
                    result: await todoistRequest({
                        method: "DELETE",
                        path: `/projects/${encodeURIComponent(id)}`,
                        apiKey: options.apiKey,
                        fetchImpl: options.fetchImpl,
                    }),
                }),
            );
            }
        case "sections.list":
            return createSuccessEnvelope(
                input.intent,
                await todoistRequest({
                    method: "GET",
                    path: "/sections",
                    apiKey: options.apiKey,
                    fetchImpl: options.fetchImpl,
                    query: buildSectionListQuery(input),
                }),
            );
        case "sections.create":
            return createSuccessEnvelope(
                input.intent,
                await todoistRequest({
                    method: "POST",
                    path: "/sections",
                    apiKey: options.apiKey,
                    fetchImpl: options.fetchImpl,
                    body: mapFields(input, SECTION_CREATE_FIELDS),
                }),
            );
        case "tasks.list":
            return createSuccessEnvelope(
                input.intent,
                await todoistRequest({
                    method: "GET",
                    path: typeof input.filter === "string" && input.filter.trim() ? "/tasks/filter" : "/tasks",
                    apiKey: options.apiKey,
                    fetchImpl: options.fetchImpl,
                    query: buildTaskListQuery(input),
                }),
            );
        case "tasks.get":
            return createSuccessEnvelope(
                input.intent,
                await todoistRequest({
                    method: "GET",
                    path: `/tasks/${encodeURIComponent(requireStringField(input, input.intent, "id"))}`,
                    apiKey: options.apiKey,
                    fetchImpl: options.fetchImpl,
                }),
            );
        case "tasks.create":
            return createSuccessEnvelope(
                input.intent,
                await todoistRequest({
                    method: "POST",
                    path: "/tasks",
                    apiKey: options.apiKey,
                    fetchImpl: options.fetchImpl,
                    body: mapFields(input, TASK_CREATE_FIELDS),
                }),
            );
        case "tasks.update":
            return createSuccessEnvelope(
                input.intent,
                await todoistRequest({
                    method: "POST",
                    path: `/tasks/${encodeURIComponent(requireStringField(input, input.intent, "id"))}`,
                    apiKey: options.apiKey,
                    fetchImpl: options.fetchImpl,
                    body: mapFields(input, TASK_UPDATE_FIELDS),
                }),
            );
        case "tasks.close":
            return executeCloseIntent(input, options);
        case "tasks.reopen":
            {
                const id = requireStringField(input, input.intent, "id");
            return createSuccessEnvelope(
                input.intent,
                pruneValue({
                    id,
                    reopened: true,
                    result: await todoistRequest({
                        method: "POST",
                        path: `/tasks/${encodeURIComponent(id)}/reopen`,
                        apiKey: options.apiKey,
                        fetchImpl: options.fetchImpl,
                    }),
                }),
            );
            }
        case "tasks.delete":
            {
                const id = requireStringField(input, input.intent, "id");
            return createSuccessEnvelope(
                input.intent,
                pruneValue({
                    id,
                    deleted: true,
                    result: await todoistRequest({
                        method: "DELETE",
                        path: `/tasks/${encodeURIComponent(id)}`,
                        apiKey: options.apiKey,
                        fetchImpl: options.fetchImpl,
                    }),
                }),
            );
            }
    }
}

export function buildProjectListQuery(input: Record<string, unknown>): Record<string, string | number | boolean | undefined> {
    return {
        cursor: asString(input.cursor),
        limit: asNumber(input.limit),
    };
}

export function buildSectionListQuery(input: Record<string, unknown>): Record<string, string | number | boolean | undefined> {
    return {
        project_id: asString(input.projectId),
        cursor: asString(input.cursor),
        limit: asNumber(input.limit),
    };
}

export function buildTaskListQuery(input: Record<string, unknown>): Record<string, string | number | boolean | undefined> {
    if (typeof input.filter === "string" && input.filter.trim()) {
        return {
            query: input.filter,
            lang: asString(input.lang),
            cursor: asString(input.cursor),
            limit: asNumber(input.limit),
        };
    }

    return {
        project_id: asString(input.projectId),
        section_id: asString(input.sectionId),
        parent_id: asString(input.parentId),
        label: asString(input.label),
        ids: Array.isArray(input.ids) ? input.ids.join(",") : undefined,
        cursor: asString(input.cursor),
        limit: asNumber(input.limit),
    };
}

export async function executeCloseIntent(
    input: TodoistInput,
    options: { apiKey: string; fetchImpl?: typeof fetch },
): Promise<TodoistSuccessEnvelope> {
    if (typeof input.id === "string") {
        const id = input.id;
        return createSuccessEnvelope(
            input.intent,
            pruneValue({
                id,
                closed: true,
                result: await todoistRequest({
                    method: "POST",
                    path: `/tasks/${encodeURIComponent(id)}/close`,
                    apiKey: options.apiKey,
                    fetchImpl: options.fetchImpl,
                }),
            }),
        );
    }

    const ids = requireStringArray(input, input.intent, "ids", true);
    const results: BatchCloseResult[] = [];

    for (const id of ids) {
        try {
            const data = await todoistRequest({
                method: "POST",
                path: `/tasks/${encodeURIComponent(id)}/close`,
                apiKey: options.apiKey,
                fetchImpl: options.fetchImpl,
            });
            results.push({ id, ok: true, data });
        } catch (error) {
            const normalized = normalizeError(error, input.intent);
            results.push({ id, ok: false, error: createFailureEnvelope(normalized).error });
        }
    }

    return createSuccessEnvelope(input.intent, { results }, ids.length);
}

export function asString(value: unknown): string | undefined {
    return typeof value === "string" ? value : undefined;
}

export function asNumber(value: unknown): number | undefined {
    return typeof value === "number" ? value : undefined;
}

// 6. output envelopes

export function getField(record: Record<string, unknown>, ...keys: string[]): unknown {
    for (const key of keys) {
        if (record[key] !== undefined) {
            return record[key];
        }
    }
    return undefined;
}

export function pruneValue(value: unknown): unknown {
    if (Array.isArray(value)) {
        const items = value
            .map((item) => pruneValue(item))
            .filter((item) => item !== undefined);
        return items;
    }

    if (!isRecord(value)) {
        if (value === null || value === "") {
            return undefined;
        }
        return value;
    }

    const pruned: Record<string, unknown> = {};
    for (const [key, nestedValue] of Object.entries(value)) {
        const cleaned = pruneValue(nestedValue);
        if (cleaned === undefined) {
            continue;
        }

        if (Array.isArray(cleaned) && cleaned.length === 0) {
            continue;
        }

        if (isRecord(cleaned) && Object.keys(cleaned).length === 0) {
            continue;
        }

        pruned[key] = cleaned;
    }

    return Object.keys(pruned).length > 0 ? pruned : undefined;
}

export function compactUser(value: unknown): unknown {
    if (!isRecord(value)) {
        return value;
    }

    return pruneValue({
        id: getField(value, "id"),
        fullName: getField(value, "full_name", "fullName"),
        email: getField(value, "email"),
        lang: getField(value, "lang"),
        timezone: isRecord(getField(value, "tz_info", "tzInfo"))
            ? getField(getField(value, "tz_info", "tzInfo") as Record<string, unknown>, "timezone")
            : undefined,
        inboxProjectId: getField(value, "inbox_project_id", "inboxProjectId"),
        startPage: getField(value, "start_page", "startPage"),
        dailyGoal: getField(value, "daily_goal", "dailyGoal"),
        weeklyGoal: getField(value, "weekly_goal", "weeklyGoal"),
        completedToday: getField(value, "completed_today", "completedToday"),
        isPremium: getField(value, "is_premium", "isPremium"),
    });
}

export function compactProject(value: unknown): unknown {
    if (!isRecord(value)) {
        return value;
    }

    return pruneValue({
        id: getField(value, "id"),
        name: getField(value, "name"),
        parentId: getField(value, "parent_id", "parentId"),
        color: getField(value, "color"),
        isFavorite: getField(value, "is_favorite", "isFavorite"),
        isArchived: getField(value, "is_archived", "isArchived"),
        viewStyle: getField(value, "view_style", "viewStyle"),
        inboxProject: getField(value, "inbox_project", "inboxProject"),
    });
}

export function compactSection(value: unknown): unknown {
    if (!isRecord(value)) {
        return value;
    }

    return pruneValue({
        id: getField(value, "id"),
        name: getField(value, "name"),
        projectId: getField(value, "project_id", "projectId"),
        isArchived: getField(value, "is_archived", "isArchived"),
    });
}

export function compactTask(value: unknown): unknown {
    if (!isRecord(value)) {
        return value;
    }

    const due = getField(value, "due");
    const deadline = getField(value, "deadline");

    return pruneValue({
        id: getField(value, "id"),
        content: getField(value, "content"),
        description: getField(value, "description"),
        projectId: getField(value, "project_id", "projectId"),
        sectionId: getField(value, "section_id", "sectionId"),
        parentId: getField(value, "parent_id", "parentId"),
        labels: getField(value, "labels"),
        priority: getField(value, "priority"),
        due: isRecord(due)
            ? pruneValue({
                  date: getField(due, "date"),
                  datetime: getField(due, "datetime"),
                  string: getField(due, "string"),
                  timezone: getField(due, "timezone"),
                  isRecurring: getField(due, "is_recurring", "isRecurring"),
              })
            : undefined,
        deadline: isRecord(deadline)
            ? pruneValue({
                  date: getField(deadline, "date"),
                  lang: getField(deadline, "lang"),
              })
            : undefined,
        completed: getField(value, "checked", "completed"),
        url: getField(value, "url"),
    });
}

export function compactTaskListItem(value: unknown): unknown {
    if (!isRecord(value)) {
        return value;
    }

    const due = getField(value, "due");

    return pruneValue({
        id: getField(value, "id"),
        content: getField(value, "content"),
        projectId: getField(value, "project_id", "projectId"),
        sectionId: getField(value, "section_id", "sectionId"),
        parentId: getField(value, "parent_id", "parentId"),
        labels: getField(value, "labels"),
        priority: getField(value, "priority"),
        due: isRecord(due)
            ? pruneValue({
                  date: getField(due, "date"),
                  datetime: getField(due, "datetime"),
                  isRecurring: getField(due, "is_recurring", "isRecurring"),
              })
            : undefined,
        completed: getField(value, "checked", "completed"),
    });
}

export function compactList(
    value: unknown,
    itemMapper: (item: unknown) => unknown,
): unknown {
    if (!isRecord(value)) {
        return value;
    }

    const rawResults = getField(value, "results");
    const items = Array.isArray(rawResults) ? rawResults.map((item) => itemMapper(item)) : [];

    return {
        items,
        count: items.length,
        nextCursor: getField(value, "next_cursor", "nextCursor") ?? null,
    };
}

export function compactResponseData(intent: TodoistIntent, data: unknown): unknown {
    switch (intent) {
        case "user.get":
            return compactUser(data);
        case "projects.list":
            return compactList(data, compactProject);
        case "projects.get":
        case "projects.create":
        case "projects.update":
            return compactProject(data);
        case "projects.delete":
            return data;
        case "sections.list":
            return compactList(data, compactSection);
        case "sections.create":
            return compactSection(data);
        case "tasks.list":
            return compactList(data, compactTaskListItem);
        case "tasks.get":
        case "tasks.create":
        case "tasks.update":
            return compactTask(data);
        case "tasks.close":
            if (isRecord(data) && Array.isArray(getField(data, "results"))) {
                const rawResults = getField(data, "results") as unknown[];
                return {
                    items: rawResults.map((item) => {
                        if (!isRecord(item)) {
                            return item;
                        }

                        return pruneValue({
                            id: getField(item, "id"),
                            ok: getField(item, "ok"),
                            error: getField(item, "error"),
                        });
                    }),
                    count: rawResults.length,
                };
            }
            return data;
        case "tasks.reopen":
            return data;
        case "tasks.delete":
            return data;
        default:
            return data;
    }
}

export function sanitizeResponseData(value: unknown): unknown {
    if (Array.isArray(value)) {
        return value.map((item) => sanitizeResponseData(item));
    }

    if (!isRecord(value)) {
        return value;
    }

    const sanitized: Record<string, unknown> = {};
    for (const [key, nestedValue] of Object.entries(value)) {
        sanitized[key] = REDACTED_RESPONSE_KEYS.has(key) ? "[redacted]" : sanitizeResponseData(nestedValue);
    }
    return sanitized;
}

export function createSuccessEnvelope(
    intent: TodoistIntent,
    data: unknown,
    requestCount = 1,
): TodoistSuccessEnvelope {
    return {
        ok: true,
        intent,
        data: sanitizeResponseData(compactResponseData(intent, data)),
        meta: {
            requestCount,
        },
    };
}

export function createFailureEnvelope(error: TodoistCliError): TodoistFailureEnvelope {
    return {
        ok: false,
        ...(error.intent ? { intent: error.intent } : {}),
        error: {
            code: error.code,
            message: error.message,
            ...(error.status !== undefined ? { status: error.status } : {}),
        },
    };
}

// 7. CLI entrypoint and help/version

export function getVersion(moduleUrl: string = import.meta.url): string {
    const packageRoot = resolvePackageRoot(moduleUrl);
    const packageJsonPath = join(packageRoot, "package.json");
    if (!existsSync(packageJsonPath)) {
        return "unknown";
    }

    try {
        const pkg = JSON.parse(readFileSync(packageJsonPath, "utf-8")) as { version?: string };
        return pkg.version ?? "unknown";
    } catch {
        return "unknown";
    }
}

export function getHelpText(moduleUrl: string = import.meta.url): string {
    return `todoist-cli v${getVersion(moduleUrl)} - Minimal JSON-first Todoist CLI for agents

Usage:
  todoist-cli '{"intent":"tasks.list","filter":"today"}'
  printf '%s' '{"intent":"tasks.close","ids":["123","456"]}' | todoist-cli
  todoist-cli --help | --version

Supported intents:
  user.get
  projects.list | projects.get | projects.create | projects.update | projects.delete
  sections.list | sections.create
  tasks.list | tasks.get | tasks.create | tasks.update | tasks.close | tasks.reopen | tasks.delete

Environment:
  TODOIST_API_KEY    Loaded from the package-local .env when present`;
}

export function writeJson(stream: Pick<NodeJS.WriteStream, "write">, value: unknown): void {
    stream.write(`${JSON.stringify(value)}\n`);
}

export function createMissingInputError(): TodoistCliError {
    return new TodoistCliError(
        "validation_error",
        "Missing JSON input. Pass a single JSON object via argv or stdin.",
    );
}

export async function runCli(args: string[], options: RunCliOptions = {}): Promise<number> {
    const stdout = options.stdout ?? process.stdout;
    const stderr = options.stderr ?? process.stderr;
    const stdin = options.stdin ?? process.stdin;
    const stdinIsTTY = options.stdinIsTTY ?? process.stdin.isTTY ?? false;
    const env = options.env ?? process.env;
    const moduleUrl = options.moduleUrl ?? import.meta.url;

    if (args.includes("--help") || args.includes("-h")) {
        stdout.write(`${getHelpText(moduleUrl)}\n`);
        return 0;
    }

    if (args.includes("--version") || args.includes("-v")) {
        stdout.write(`${getVersion(moduleUrl)}\n`);
        return 0;
    }

    const rawInput = await resolveRawInput(args, stdin, stdinIsTTY);
    if (!rawInput) {
        writeJson(stderr, createFailureEnvelope(createMissingInputError()));
        return 1;
    }

    let intentForFailure: string | undefined;

    try {
        const parsed = parseJsonInput(rawInput);
        if (typeof parsed.intent === "string") {
            intentForFailure = parsed.intent;
        }

        const input = validateInput(parsed);
        intentForFailure = input.intent;
        loadPackageEnv(moduleUrl, env);

        const envelope = await executeIntent(input, {
            apiKey: getTodoistApiKey(env),
            fetchImpl: options.fetchImpl,
        });
        writeJson(stdout, envelope);
        return 0;
    } catch (error) {
        const normalized = normalizeError(error, intentForFailure);
        writeJson(stderr, createFailureEnvelope(normalized));
        return 1;
    }
}

export function isDirectExecution(moduleUrl: string, entryPath = process.argv[1]): boolean {
    if (!entryPath) {
        return false;
    }

    return resolveExecutablePath(fileURLToPath(moduleUrl)) === resolveExecutablePath(entryPath);
}

export function resolveExecutablePath(path: string): string {
    try {
        return resolve(realpathSync(path));
    } catch {
        return resolve(path);
    }
}

export async function main(): Promise<void> {
    process.exitCode = await runCli(process.argv.slice(2));
}

if (isDirectExecution(import.meta.url)) {
    void main();
}
