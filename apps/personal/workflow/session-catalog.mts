import { existsSync, lstatSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Card, Notice, SessionClient } from "../contracts.js";
import { localDay, receive, Store } from "./desk.mjs";
import { sessionMetadata } from "./session-hook.mjs";

export interface SessionTarget {
    title: string;
    client: SessionClient;
    href: string;
    at: number;
    cwd: string;
}

const validId = (value: unknown): value is string => typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
const titleOf = (value: unknown) => typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 160) : "";

function inWorkspace(root: string, cwd: string) {
    if (!root || !isAbsolute(cwd)) return false;
    const path = relative(root, cwd);
    return !isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`) && path.split(sep)[0].toLowerCase() !== "playground";
}

export function sessionCatalog(home: string, appData: string | undefined, workspace: string, cards: Card[], now: number) {
    const sessions = new Map<string, SessionTarget>();
    const watching = new Set(cards.filter(c => c.id.startsWith("session:")).map(c => c.id.slice(8)));
    const problems: string[] = [];
    const ambiguous = new Set<string>();
    const since = new Date(now).setHours(0, 0, 0, 0);
    function add(id: string, target: SessionTarget) {
        if (target.title === id) target.title = "";
        if (!Number.isFinite(target.at)) return;
        if (!watching.has(id) && (target.at < since || !target.title || !inWorkspace(workspace, target.cwd))) return;
        if (sessions.has(id) && sessions.get(id)?.href !== target.href) ambiguous.add(id);
        sessions.set(id, target);
    }
    function read(label: string, file: string, query: (db: DatabaseSync) => void) {
        if (!existsSync(file)) return;
        try {
            if (!lstatSync(file).isFile()) throw new Error("Expected a local index.");
            const db = new DatabaseSync(file, { readOnly: true });
            try {
                query(db);
            } finally {
                db.close();
            }
        } catch (error) {
            problems.push(`${label} session index unavailable: ${(error as Error).message}`);
        }
    }
    const ids = JSON.stringify([...watching]);
    read("Copilot Desktop", join(home, "data.db"), db => {
        // Match the app's own workspace ID. A runtime ID alone is not a Desktop link.
        const rows = db.prepare(`
            SELECT s.id AS sdk, COALESCE(w.id, s.id) AS app, COALESCE(NULLIF(w.name,''),s.title) AS title, s.updated_at AS updated
            FROM sessions s LEFT JOIN workspaces w ON w.session_id = s.id
            WHERE s.archived_at IS NULL AND s.execution_location = 'local' AND w.archived_at IS NULL
              AND ((s.session_type = 'project' AND w.id IS NOT NULL) OR s.session_type = 'general_chat')
              AND (s.updated_at >= ? OR s.id IN (SELECT value FROM json_each(?)))`).all(new Date(since).toISOString(), ids);
        for (const row of rows) {
            if (!validId(row.sdk) || !validId(row.app)) continue;
            const meta = sessionMetadata(home, row.sdk);
            if (meta?.client === "ado-pr-ops") continue;
            add(row.sdk, { title: titleOf(row.title) || meta?.name || "", at: Date.parse(String(row.updated)), cwd: meta?.cwd ?? "",
                client: "Copilot Desktop", href: `ghapp://sessions/${row.app}` });
        }
    });
    if (appData) for (const edition of ["Code", "Code - Insiders"]) {
        const client = edition === "Code" ? "VS Code" : "VS Code Insiders";
        const scheme = edition === "Code" ? "vscode" : "vscode-insiders";
        read(client, join(appData, edition, "User", "globalStorage", "agent-host.db"), db => {
            // A VS Code window opens a chat resource, not the SDK session backing it.
            const rows = db.prepare(`
                SELECT json_extract(c.provider_data,'$.sdkSessionId') AS sdk, c.owner_session_uri AS resource,
                       COALESCE(NULLIF(json_extract(s.payload,'$.data.summary'),''),
                           CASE WHEN json_extract(s.payload,'$.data.chats[0].uri') = c.chat_uri
                                THEN json_extract(s.payload,'$.data.chats[0].summary') END) AS title, s.modified_time AS updated,
                       json_extract(s.payload,'$.data.workingDirectories[0]') AS folder
                FROM chats_v2 c JOIN sessions_v2 s ON s.session_uri = c.owner_session_uri
                JOIN session_chat_catalogs h ON h.session_uri = s.session_uri AND h.default_chat_uri = c.chat_uri
                WHERE s.provider = 'copilotcli' AND s.verified = 1 AND s.is_chat_backing = 0 AND c.tombstoned = 0 AND c.archived = 0
                  AND json_valid(c.provider_data) AND json_valid(s.payload)
                  AND COALESCE(json_extract(s.payload,'$.data.isArchived'),0) = 0
                  AND (s.modified_time >= ? OR sdk IN (SELECT value FROM json_each(?)))`).all(since, ids);
            for (const row of rows) {
                if (!validId(row.sdk) || typeof row.resource !== "string" || !/^copilotcli:\/[\w-]{1,128}$/.test(row.resource)) continue;
                const meta = sessionMetadata(home, row.sdk);
                if (meta?.client === "ado-pr-ops") continue;
                if (row.folder && (typeof row.folder !== "string" || !/^file:\/\/\/(?!\/)/i.test(row.folder))) continue;
                const cwd = typeof row.folder === "string" && row.folder ? fileURLToPath(row.folder) : meta?.cwd;
                if (!cwd || !isAbsolute(cwd) || cwd.startsWith("\\\\") || !existsSync(cwd) || !lstatSync(cwd).isDirectory()) continue;
                const query = new URLSearchParams({ windowId: "_blank", session: `agent-host-${row.resource}` });
                const href = `${scheme}://file${pathToFileURL(cwd).pathname}?${query}`;
                add(row.sdk, { title: titleOf(row.title) || meta?.name || "", at: Number(row.updated), client, href, cwd });
            }
        });
    }
    for (const id of ambiguous) sessions.delete(id);
    return { sessions, problems };
}

export function refreshSessionNames(store: Store, home: string, appData?: string, now = Date.now()) {
    const { sessions, problems } = sessionCatalog(home, appData, store.data.workspace, store.data.cards, now);
    const existing = new Set(store.data.cards.map(c => c.id));
    const added: Notice[] = [];
    for (const [sdk, target] of sessions) {
        const id = `session:${sdk}`;
        if (existing.has(id) || localDay(target.at) !== localDay(now)) continue;
        added.push({ id, group: id, source: "Copilot", title: target.title, client: target.client, detail: "Recent workspace activity",
            version: `recent:${target.at}`, at: target.at, session: "recent", level: "update", url: "" });
    }
    const edits = new Map<string, Pick<Notice, "title" | "client" | "at">>();
    for (const card of store.data.cards) {
        const part = card.parts[0];
        if (!part.session || !card.id.startsWith("session:")) continue;
        const id = card.id.slice(8);
        const target = sessions.get(id);
        const oldSuffix = ` · ${id.slice(0, 8)}`;
        const fallback = part.title.endsWith(oldSuffix) ? `Session in ${part.title.slice(0, -oldSuffix.length)}` : part.title;
        const title = target?.title || sessionMetadata(home, id)?.name || fallback;
        const at = part.session === "recent" && target ? target.at : part.at;
        if (title !== part.title || part.client !== target?.client || at !== part.at) edits.set(card.id, { title, client: target?.client, at });
    }
    if (added.length || edits.size) store.change(draft => {
        for (const card of draft.cards) {
            const edit = edits.get(card.id);
            if (edit) {
                Object.assign(card.parts[0], edit);
                if (card.parts[0].session === "recent") card.changed = edit.at;
            }
        }
        if (added.length) receive(draft, added, now);
    });
    return problems;
}
