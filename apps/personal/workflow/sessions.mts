import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Notice, SessionState, Settings } from "../contracts.js";
import { Invalid, object, receive, Store, text } from "./desk.mjs";
import type { Turn } from "./session-hook.mjs";

const events = ["userPromptSubmitted", "agentStop", "notification", "errorOccurred", "sessionEnd"];
const labels: Record<SessionState, string> = {
    working: "Working", ready: "New reply", input: "Waiting for your input", failed: "Turn failed", stopped: "Stopped", recent: "Recent activity",
};

export function hookConfig(home: string, folder: string, excerpts: boolean): string {
    const script = join(import.meta.dirname, "session-hook.mjs");
    const hooks = Object.fromEntries(events.map(event => [event, [{
        type: "command", exec: process.execPath,
        args: [script, event, folder, home, excerpts ? "excerpt" : "status"],
        env: { ELECTRON_RUN_AS_NODE: "1" }, timeoutSec: 5,
    }]]));
    return JSON.stringify({ version: 1, hooks }, null, 2) + "\n";
}

export function configureHooks(home: string, folder: string, previous: Settings, next: Settings): void {
    if (!next.hooks && !previous.hooks) return;
    const path = join(home, "hooks", "devis-personal.json");
    const current = existsSync(path) ? readFileSync(path, "utf8") : null;
    const desired = next.hooks ? hookConfig(home, folder, next.excerpts) : null;
    if (current === desired) return;
    if (current !== null && (!previous.hooks || current !== hookConfig(home, folder, previous.excerpts))) {
        throw new Invalid(`Not replacing an unrecognized hook. Check ${path}.`);
    }
    if (!desired) {
        unlinkSync(path);
        return;
    }
    mkdirSync(dirname(path), { recursive: true });
    if (current === null) writeFileSync(path, desired, { flag: "wx" });
    else {
        writeFileSync(`${path}.tmp`, desired, { flag: "wx" });
        renameSync(`${path}.tmp`, path);
    }
}

function readTurn(path: string): Turn {
    const raw = object(JSON.parse(readFileSync(path, "utf8")));
    const status = Object.keys(labels).find((key): key is SessionState => key === raw.status);
    if (!status || typeof raw.at !== "number" || !Number.isFinite(raw.at)) throw new Invalid("Invalid Copilot event.");
    return { id: text(raw.id, "a session id", 128, true), at: raw.at, title: text(raw.title, "a session name"),
        status, excerpt: text(raw.excerpt, "a reply preview", 240), digest: text(raw.digest, "a reply digest", 64) };
}

export function collectTurns(store: Store, folder: string): Notice[] {
    const dir = join(folder, "turns");
    if (!store.data.settings.hooks || !existsSync(dir)) return [];
    const files = readdirSync(dir).filter(name => /^[a-f0-9-]{36}\.json$/i.test(name)).map(name => join(dir, name));
    if (!files.length) return [];
    const turns: Turn[] = [];
    const failures: string[] = [];
    for (const path of files) {
        try {
            turns.push(readTurn(path));
        } catch (error) {
            failures.push((error as Error).message);
        }
    }
    let alerts: Notice[] = [];
    store.change(state => {
        const changes = new Map<string, Notice>();
        for (const turn of turns.sort((a, b) => a.at - b.at)) {
            const id = `session:${turn.id}`;
            const old = changes.get(id) ?? state.cards.find(c => c.id === id)?.parts[0];
            if (turn.status === "stopped" && (old?.session === "ready" || old?.session === "failed")) continue;
            changes.set(id, {
                id, group: id, source: "Copilot", at: turn.at, version: `${turn.status}:${turn.at}:${turn.digest}`,
                title: turn.title, session: turn.status, url: "",
                level: turn.status === "input" || turn.status === "failed" ? "action" : "update",
                detail: state.settings.excerpts && turn.excerpt ? turn.excerpt : labels[turn.status],
            });
        }
        alerts = receive(state, [...changes.values()]);
        state.health.Copilot = { at: Date.now(), problem: failures[0] ?? "" };
    });
    for (const path of files) unlinkSync(path);
    return alerts;
}
