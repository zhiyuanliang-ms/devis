import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Desk, Notice, Progress, Settings, Snapshot, Task } from "../contracts.js";

export const emptyProgress = (): Progress => ({ pulls: {}, days: [], checked: 0, problem: "" });

interface Removal {
    id: string;
    batch: string;
    at: number;
    taskId: string;
    index: number;
    deleted?: Task;
}

export interface State extends Desk {
    dismissedSteps?: string[];
    desktopLauncher?: string;
    removals: Removal[];
    cursors: { teams: Record<string, string>; inbox: string | null; sent: string | null; mailIds: Record<string, number> };
}

export const defaults = (): State => ({
    tasks: [], projects: [], agenda: [], cards: [], removals: [], planDate: "", workspace: "", health: {},
    progress: emptyProgress(),
    settings: {
        orgs: [], autoPlan: false, dailyReview: false, teams: false, mail: false, calendar: false, s360: false,
        sound: false, summaries: false, hooks: false, excerpts: false,
    },
    cursors: { teams: {}, inbox: null, sent: null, mailIds: {} },
});

export class Store {
    readonly path: string;
    data: State;
    revision = 1;

    constructor(folder: string) {
        mkdirSync(folder, { recursive: true });
        this.path = join(folder, "desk.json");
        if (!existsSync(this.path)) {
            this.data = defaults();
            return;
        }
        const saved = JSON.parse(readFileSync(this.path, "utf8"));
        if (saved?.version !== 1 || !Array.isArray(saved.data?.tasks) || !Array.isArray(saved.data?.projects)
            || !Array.isArray(saved.data?.cards) || !saved.data?.settings || !saved.data.cursors) {
            throw new Error(`Cannot read ${this.path}. Your file has not been changed.`);
        }
        delete saved.data.focus;
        this.data = saved.data;
        this.data.settings.autoPlan ??= false;
        this.data.settings.dailyReview ??= false;
        this.data.progress ??= emptyProgress();
        this.data.removals ??= [];
        this.data.removals = recent(this.data);
    }

    // Apply each completed read to the latest state, never to a snapshot from before an await.
    change(apply: (draft: State) => void, options: { automaticPlan?: boolean } = {}): void {
        const draft = structuredClone(this.data);
        apply(draft);
        updateRemovals(draft, this.data.tasks, options.automaticPlan);
        writeFileSync(`${this.path}.tmp`, JSON.stringify({ version: 1, data: draft }), { flush: true, mode: 0o600 });
        renameSync(`${this.path}.tmp`, this.path);
        this.data = draft;
        this.revision++;
    }
}

export function localDay(now = Date.now()): string {
    const date = new Date(now);
    return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

export class Invalid extends Error {}

const recent = (state: State, now = Date.now()) => state.removals.filter(r => now - r.at < 30 * 86_400_000);

// Compare committed versions so a chat preview never creates an undo record.
function updateRemovals(state: State, previous: Task[], automatic: boolean | undefined) {
    const current = new Map(state.tasks.map(t => [t.id, t]));
    const now = Date.now();
    state.removals = recent(state, now).filter(r => {
        const live = current.get(r.taskId);
        return r.deleted ? !live : live && !live.planned && live.status !== "done";
    });
    if (automatic) return;
    const removed: Removal[] = [];
    for (const [index, task] of previous.entries()) {
        const live = current.get(task.id);
        if (live && (!task.planned || live.planned || live.status === "done")) continue;
        removed.push({ id: randomUUID(), batch: removed[0]?.batch ?? randomUUID(), at: now, taskId: task.id, index,
            deleted: live ? undefined : structuredClone(task) });
    }
    state.removals.unshift(...removed);
}

export function removedItems(state: State): Snapshot["removed"] {
    return recent(state).map(({ id, batch, at, taskId, deleted }) => {
        const task = deleted ?? find(state.tasks, taskId);
        return { id, batch, at, title: task.title, project: state.projects.find(p => p.id === task.project)?.title ?? "",
            deleted: !!deleted, planned: deleted?.planned ?? true };
    });
}

export function linkedCardIds(state: State) {
    return new Set([...state.tasks.flatMap(t => t.links), ...recent(state).flatMap(r => r.deleted?.links ?? [])]);
}

export const desktopLink = /^ghapp:\/\/sessions\/[a-z0-9_-]{1,128}$/i;

export function object(input: unknown): Record<string, unknown> {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Invalid("Expected an object.");
    return input as Record<string, unknown>;
}

export function text(value: unknown, label: string, max = 200, required = false): string {
    if (typeof value !== "string" || (required && !value.trim()) || value.trim().length > max) {
        throw new Invalid(`Enter ${label} (${required ? 1 : 0}-${max} characters).`);
    }
    return value.trim();
}

function date(value: unknown): string {
    if (value === "") return "";
    if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d$/.test(value) || localDay(Date.parse(`${value}T12:00:00`)) !== value) {
        throw new Invalid("Choose a valid date.");
    }
    return value;
}

function choice<T extends string>(value: unknown, values: readonly T[]): T {
    const result = values.find(v => value === v);
    if (!result) throw new Invalid(`Expected one of: ${values.join(", ")}.`);
    return result;
}

function flag(value: unknown): boolean {
    if (typeof value !== "boolean") throw new Invalid("Expected an on/off setting.");
    return value;
}

export function settings(input: unknown): Settings {
    const fields = object(input);
    if (!Array.isArray(fields.orgs) || fields.orgs.length > 10) throw new Invalid("Enter up to 10 Azure DevOps organizations.");
    const orgs = fields.orgs.map(org => {
        if (typeof org !== "string" || !/^[a-z0-9](?:[a-z0-9-]{0,48}[a-z0-9])?$/i.test(org)) throw new Invalid("Use organization names, not URLs.");
        return org.toLowerCase();
    });
    const hooks = flag(fields.hooks);
    return {
        orgs: [...new Set(orgs)], autoPlan: flag(fields.autoPlan), dailyReview: flag(fields.dailyReview),
        teams: flag(fields.teams), mail: flag(fields.mail), calendar: flag(fields.calendar),
        s360: flag(fields.s360), summaries: flag(fields.summaries), sound: flag(fields.sound),
        hooks, excerpts: hooks && flag(fields.excerpts),
    };
}

function find<T extends { id: string }>(items: T[], id: unknown): T {
    const found = items.find(item => item.id === id);
    if (!found) throw new Invalid("Item no longer available. Refresh your view.");
    return found;
}

function attach(state: State, task: Task, id: unknown): void {
    const card = find(state.cards, id);
    const other = state.tasks.find(t => t.id !== task.id && t.links.includes(card.id));
    if (other) throw new Invalid(`Already linked to "${other.title}".`);
    if (!task.links.includes(card.id)) task.links.push(card.id);
    card.dismissed = true;
}

function plan(task: Task, planned: boolean, now: number): void {
    if (task.status === "done") throw new Invalid("Reopen the task first.");
    delete task.autoPlanned;
    task.planned = planned;
    if (planned && task.status === "backlog") task.status = "active";
    task.changed = now;
}

export function command(state: State, input: unknown, folders: readonly string[], now = Date.now()): void {
    const b = object(input);
    switch (b.kind) {
        case "task": {
            const t = object(b.task);
            const old = t.id === "" ? null : find(state.tasks, t.id);
            const status = choice(t.status, ["active", "waiting", "done", "backlog"]);
            const task: Task = {
                id: old?.id ?? randomUUID(),
                title: text(t.title, "a task", 300, true),
                notes: text(t.notes, "notes", 4000),
                project: t.project === "" ? "" : find(state.projects, t.project).id,
                priority: choice(t.priority, ["high", "normal", "low"]),
                status, due: date(t.due), planned: status !== "done" && flag(t.planned),
                waitingFor: status === "waiting" ? text(t.waitingFor, "who or what you are waiting for", 200, true) : "",
                followUp: status === "waiting" ? date(t.followUp) : "",
                links: old?.links ?? [], changed: now,
            };
            if (task.planned && task.status === "backlog") task.status = "active";
            if (b.card) attach(state, task, b.card);
            if (old?.planned || task.planned) state.planDate = localDay(now);
            if (old) {
                if (old.project !== task.project) {
                    delete old.knowledgeKey;
                    delete old.origin;
                }
                Object.assign(old, task);
                delete old.autoPlanned;
            } else state.tasks.push(task);
            return;
        }
        case "toggle": {
            const task = find(state.tasks, b.id);
            if (task.planned || b.field === "planned") state.planDate = localDay(now);
            if (b.field === "planned") plan(task, !task.planned, now);
            else if (b.field === "done") {
                task.status = task.status === "done" ? "active" : "done";
                delete task.autoPlanned;
                task.planned = false;
                task.waitingFor = task.followUp = "";
                task.changed = now;
            } else throw new Invalid("Unknown task field.");
            return;
        }
        case "followed-up": {
            const task = find(state.tasks, b.id);
            if (task.status !== "waiting" || !task.followUp || task.followUp !== b.date || task.followUp > localDay(now)) {
                throw new Invalid("This follow-up has changed. Refresh your view.");
            }
            task.followUp = "";
            task.changed = now;
            return;
        }
        case "link": {
            const task = find(state.tasks, b.id);
            if (b.remove === true) task.links = task.links.filter(id => id !== b.card);
            else attach(state, task, b.card);
            task.changed = now;
            return;
        }
        case "session-link": {
            const card = find(state.cards, b.id);
            const link = text(b.link, "a Copilot app link", 240);
            if (!card.parts[0].session || (link && !desktopLink.test(link))) {
                throw new Invalid("Paste the ghapp://sessions/ link from the desktop app.");
            }
            card.sessionLink = link;
            return;
        }
        case "move": {
            const task = find(state.tasks, b.id);
            const before = find(state.tasks, b.before);
            if (task === before || task.priority !== before.priority) throw new Invalid("Move within the same priority.");
            if (task.planned) state.planDate = localDay(now);
            delete task.autoPlanned;
            state.tasks.splice(state.tasks.indexOf(task), 1);
            state.tasks.splice(state.tasks.indexOf(before), 0, task);
            return;
        }
        case "remove": {
            const task = find(state.tasks, b.id);
            if (task.planned) state.planDate = localDay(now);
            if (task.knowledgeKey) (state.dismissedSteps ??= []).push(task.knowledgeKey);
            state.tasks.splice(state.tasks.indexOf(task), 1);
            return;
        }
        case "recover": {
            const items = recent(state, now).filter(r => r.id === b.id || r.batch === b.id);
            if (!items.length) throw new Invalid("This removal has expired or was already restored.");
            for (const item of items) {
                const task = item.deleted ?? find(state.tasks, item.taskId);
                if (item.deleted) {
                    const other = state.tasks.find(t => t.id === task.id || (task.knowledgeKey && t.knowledgeKey === task.knowledgeKey));
                    if (other) throw new Invalid(`Already tracked as "${other.title}".`);
                    const owner = state.tasks.find(t => t.links.some(id => task.links.includes(id)));
                    if (owner) throw new Invalid(`Unlink the activity from "${owner.title}" before restoring this task.`);
                    if (task.knowledgeKey) state.dismissedSteps = state.dismissedSteps?.filter(key => key !== task.knowledgeKey);
                } else {
                    state.tasks.splice(state.tasks.indexOf(task), 1);
                }
                if (!item.deleted || task.planned) {
                    plan(task, true, now);
                    state.planDate = localDay(now);
                }
                state.tasks.splice(item.index, 0, task);
            }
            state.removals = state.removals.filter(r => !items.includes(r));
            return;
        }
        case "project": {
            const p = object(b.project);
            const old = p.id === "" ? null : find(state.projects, p.id);
            const folder = text(p.folder, "a Knowledge folder");
            if (folder && folder !== old?.folder && !folders.includes(folder)) throw new Invalid("Choose a listed Knowledge folder.");
            if (folder && state.projects.some(other => other.folder === folder && other !== old)) throw new Invalid("This folder is already linked.");
            const project = { title: text(p.title, "a project name", 160, true), goal: text(p.goal, "a goal", 1000), folder };
            if (old) Object.assign(old, project);
            else state.projects.push({ ...project, id: randomUUID(), visited: 0 });
            return;
        }
        case "visit":
            find(state.projects, b.id).visited = now;
            return;
        case "card": {
            const card = find(state.cards, b.id);
            if (b.action === "quiet") card.quiet = !card.quiet;
            else if (b.action === "watch") card.watch = !card.watch;
            else if (b.action === "dismiss") card.dismissed = true;
            else if (b.action === "done") {
                if (card.changed !== b.changed) throw new Invalid("A newer update arrived. Check it before marking Done.");
                card.dismissed = true;
                card.acknowledged = Object.fromEntries(card.parts.map(p => [p.id, p.version]));
            } else if (b.action === "restore") {
                card.dismissed = false;
                card.later = "";
                delete card.acknowledged;
            } else if (b.action === "later") {
                const until = date(b.date);
                if (until <= localDay(now)) throw new Invalid("Choose a future date.");
                card.dismissed = false;
                card.later = until;
            } else throw new Invalid("Unknown inbox action.");
            return;
        }
        case "plan": {
            if (!Array.isArray(b.ids)) throw new Invalid("Choose tasks for your plan.");
            const chosen = new Set(b.ids.map(id => find(state.tasks, id)));
            for (const task of state.tasks) {
                if (chosen.has(task) !== task.planned) plan(task, chosen.has(task), now);
                delete task.autoPlanned;
            }
            state.planDate = localDay(now);
            return;
        }
        default:
            throw new Invalid("Unknown action.");
    }
}

/** Each source owns only its part of a card. Updates never complete a task or move it into today's plan. */
export function receive(state: State, notices: Notice[], now = Date.now()): Notice[] {
    const alerts = new Map<string, Notice>();
    for (const next of notices) {
        let card = state.cards.find(c => c.id === next.group);
        if (!card) {
            card = { id: next.group, parts: [], changed: now, dismissed: false, later: "", quiet: false, watch: false };
            state.cards.push(card);
        }
        const previous = card.parts.find(p => p.id === next.id);
        if (previous && (previous.version === next.version || (previous.at > next.at && previous.session !== "recent"))) continue;
        if (!next.url && previous?.url) next.url = previous.url;
        card.parts = [next, ...card.parts.filter(p => p.id !== next.id)].sort((a, b) => b.at - a.at).slice(0, 8);
        card.changed = next.session === "recent" ? next.at : now;
        card.dismissed = false;
        if (!card.quiet && card.later <= localDay(now)
            && (next.level === "urgent" || (next.session && ["input", "ready", "failed"].includes(next.session)))) {
            alerts.set(card.id, next);
        } else if (next.session) alerts.delete(card.id);
    }
    const linked = linkedCardIds(state);
    state.cards = state.cards.filter(c => linked.has(c.id) || c.watch || c.quiet || c.later > localDay(now)
        || now - c.changed < 14 * 86_400_000 || (!c.dismissed && c.parts.some(n => n.level === "action" || n.level === "urgent")));
    return [...alerts.values()];
}
