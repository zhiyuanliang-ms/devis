export type Status = "backlog" | "active" | "waiting" | "done";
export type Priority = "high" | "normal" | "low";
export type Level = "urgent" | "action" | "update" | "misc";
export type Source = "PR" | "Teams" | "Mail" | "Meeting" | "S360" | "Copilot";
export type SessionState = "working" | "input" | "ready" | "failed" | "stopped" | "recent";
export type SessionClient = "Copilot Desktop" | "VS Code" | "VS Code Insiders";

export type Reference = { label: string; document: string } | { label: string; url: string };

export interface WorkContext {
    subject: string;
    links: Reference[];
    caveat?: string;
}

export interface PullState {
    title: string;
    status: "Open" | "Draft" | "Merged" | "Closed";
    changed: number;
    checked: number;
    revision: string;
}

export interface ProgressEvent {
    key: string;
    at: number;
    project: string;
    text: string;
    url?: string;
    card?: string;
    task?: string;
}

export interface DayReview {
    day: string;
    events: ProgressEvent[];
    summary?: string;
    summarizedAt?: number;
    problem?: string;
}

export interface Progress {
    pulls: Record<string, PullState>;
    days: DayReview[];
    checked: number;
    problem: string;
}

export interface Task {
    id: string;
    title: string;
    project: string;
    notes: string;
    priority: Priority;
    status: Status;
    planned: boolean;
    due: string;
    waitingFor: string;
    followUp: string;
    links: string[];
    changed: number;
    knowledgeKey?: string;
    origin?: WorkContext;
    autoPlanned?: boolean;
    lastUpdate?: { at: number; text: string };
}

export interface Project {
    id: string;
    title: string;
    goal: string;
    folder: string;
    visited: number;
}

export interface Context {
    folder: string;
    title: string;
    goal: string;
    progress: string[];
    decisions: string[];
    next: string[];
    questions: string[];
    updated: number;
    asOf: string;
    links: Reference[];
    steps: Record<string, WorkContext>;
}

export interface Notice {
    id: string;
    group: string;
    source: Source;
    version: string;
    at: number;
    title: string;
    detail: string;
    url: string;
    level: Level;
    session?: SessionState;
    client?: SessionClient;
    resolved?: boolean;
    prUrl?: string;
}

export interface Card {
    id: string;
    parts: Notice[];
    changed: number;
    dismissed: boolean;
    later: string;
    quiet: boolean;
    watch: boolean;
    sessionLink?: string;
    acknowledged?: Record<string, string>;
}

export interface Appointment {
    id: string;
    start: string;
    end: string;
    allDay: boolean;
    subject: string;
    url: string;
}

export interface Settings {
    orgs: string[];
    autoPlan: boolean;
    dailyReview: boolean;
    teams: boolean;
    mail: boolean;
    calendar: boolean;
    s360: boolean;
    summaries: boolean;
    sound: boolean;
    hooks: boolean;
    excerpts: boolean;
}

export interface Health {
    at: number;
    lastSuccess?: number;
    nextRead?: number;
    problem: string;
}

export interface Desk {
    tasks: Task[];
    projects: Project[];
    cards: Card[];
    agenda: Appointment[];
    planDate: string;
    workspace: string;
    settings: Settings;
    health: Record<string, Health>;
    progress: Progress;
}

export interface Snapshot extends Desk {
    revision: number;
    today: string;
    syncing: boolean;
    knowledge: Context[];
    guides: string[];
    hasProjectContext: boolean;
    agency: boolean;
    version: string;
    planning: { running: boolean; problem: string };
    taskContext: Record<string, WorkContext>;
    trackedPulls: Record<string, string>;
    reviewing: boolean;
    removed: { id: string; batch: string; at: number; title: string; project: string; deleted: boolean; planned: boolean }[];
}

export interface PlanPreview {
    token: string;
    items: { title: string; project: string; priority: Priority; due: string; previous?: string; context: WorkContext }[];
    removed: string[];
}

export interface DevisReply {
    answer: string;
    recover?: boolean;
    plan?: PlanPreview;
    update?: { token: string; task: string; entry: string; document: string; day: string };
    handoff?: { token: string; request: string; workspace: string };
}

export type Command =
    | { kind: "task"; task: Omit<Task, "changed" | "links" | "knowledgeKey" | "origin" | "autoPlanned" | "lastUpdate">; card?: string }
    | { kind: "link"; id: string; card: string; remove?: boolean }
    | { kind: "session-link"; id: string; link: string }
    | { kind: "toggle"; id: string; field: "done" | "planned" }
    | { kind: "followed-up"; id: string; date: string }
    | { kind: "move"; id: string; before: string }
    | { kind: "remove"; id: string }
    | { kind: "recover"; id: string }
    | { kind: "project"; project: Omit<Project, "visited"> }
    | { kind: "visit"; id: string }
    | { kind: "card"; id: string; action: "dismiss" | "restore" | "later" | "quiet" | "watch"; date?: string }
    | { kind: "card"; id: string; action: "done"; changed: number }
    | { kind: "plan"; ids: string[] };
