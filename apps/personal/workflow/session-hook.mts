import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { SessionState } from "../contracts.js";

export interface Turn {
    id: string;
    title: string;
    at: number;
    status: SessionState;
    excerpt: string;
    digest: string;
}

const record = (v: unknown): Record<string, unknown> =>
    v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};

// Never copy a transcript, prompt, tool result or previous turn into the inbox.
export function latestAnswer(tail: string, limit = 240): string {
    for (const line of tail.trimEnd().split("\n").reverse()) {
        if (!line.trim().startsWith("{")) continue;
        let event;
        try {
            event = record(JSON.parse(line));
        } catch (error) {
            if (error instanceof SyntaxError) continue;
            throw error;
        }
        const data = record(event.data);
        if (event.agentId || data.parentToolCallId) continue;
        if (event.type === "user.message") break;
        const answer = event.type === "session.task_complete" && data.success !== false ? data.summary
            : event.type === "assistant.message" && data.phase !== "commentary" && !(Array.isArray(data.toolRequests) && data.toolRequests.length)
              ? data.content : "";
        if (typeof answer !== "string" || !answer.trim()) continue;
        return answer.replace(/```[\s\S]*?(?:```|$)/g, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
            .replace(/[*#`]/g, "").replace(/\s+/g, " ").trim().slice(0, limit);
    }
    return "";
}

function excerptOf(home: string, id: string, path: unknown, limit = 240): string {
    if (typeof path !== "string" || !path.endsWith(".jsonl") || !existsSync(path)) return "";
    const expected = resolve(home, "session-state", id);
    const real = realpathSync(path);
    if (dirname(real) !== expected) return "";
    const fd = openSync(real, "r");
    try {
        const stat = fstatSync(fd);
        if (!stat.isFile()) return "";
        const size = Math.min(stat.size, 128 * 1024);
        const buffer = Buffer.alloc(size);
        const bytes = readSync(fd, buffer, 0, size, stat.size - size);
        return latestAnswer(buffer.toString("utf8", 0, bytes), limit);
    } finally {
        closeSync(fd);
    }
}

const digest = (value: string) => createHash("sha256").update(value).digest("hex");

/** Never summarize a different turn if the user continued the conversation. */
export function replyForSummary(home: string, id: string, version: string): string {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return "";
    const answer = excerptOf(home, id, join(home, "session-state", id, "events.jsonl"), 8000);
    return answer && version.endsWith(`:${digest(answer)}`) ? answer : "";
}

export function toTurn(event: string, input: unknown, folder: string, home: string, excerpts: boolean): Turn | null {
    const body = record(input);
    const id = body.sessionId ?? body.session_id;
    if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(id) || body.agentId || body.agent_id) return null;
    const cwd = typeof body.cwd === "string" ? body.cwd : "";
    if (cwd && resolve(cwd).toLowerCase() === resolve(folder, "sdk").toLowerCase()) return null;
    const at = typeof body.timestamp === "number" ? body.timestamp : Date.parse(String(body.timestamp));
    if (!Number.isFinite(at)) throw new Error("Missing Copilot event time.");
    let status: SessionState;
    if (event === "userPromptSubmitted") status = "working";
    else if (event === "agentStop") status = "ready";
    else if (event === "notification" && ["permission_prompt", "elicitation_dialog"].includes(String(body.notification_type))) status = "input";
    else if (event === "errorOccurred" && body.recoverable === false) status = "failed";
    else if (event === "sessionEnd" && (body.reason === "error" || body.reason === "timeout")) status = "failed";
    else if (event === "sessionEnd") status = "stopped";
    else return null;
    const name = basename(cwd) || "Copilot";
    const title = `${process.env.VSCODE_PID ? "VS Code · " : ""}${name.slice(0, 80)} · ${id.slice(0, 8)}`;
    let answer = "";
    if (excerpts && status === "ready") {
        try {
            answer = excerptOf(home, id, body.transcriptPath ?? body.transcript_path, 8000);
        } catch (error) {
            console.error("Devis could not read the last reply:", (error as Error).message);
        }
    }
    return { id, title, at, status, excerpt: answer.slice(0, 240), digest: answer ? digest(answer) : "" };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const [, , event, folder, home, mode] = process.argv;
    const turn = toTurn(event, JSON.parse(readFileSync(0, "utf8")), folder, home, mode === "excerpt");
    if (turn) {
        const dir = join(folder, "turns");
        mkdirSync(dir, { recursive: true });
        const name = randomUUID();
        const temp = join(dir, `${name}.tmp`);
        writeFileSync(temp, JSON.stringify(turn), { mode: 0o600 });
        renameSync(temp, join(dir, `${name}.json`));
    }
    process.stdout.write("{}");
}
