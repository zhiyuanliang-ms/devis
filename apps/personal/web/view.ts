import type { Card, Level, Reference, Snapshot, Task, WorkContext } from "../contracts.js";

export const h = (value: string | number) => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");

const paths = {
  plus: "M12 5v14M5 12h14",
  ask: "m12 3 2.4 6.6L21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4Z",
  focus: "M9 4H5a1 1 0 0 0-1 1v4m11-5h4a1 1 0 0 1 1 1v4m0 6v4a1 1 0 0 1-1 1h-4m-6 0H5a1 1 0 0 1-1-1v-4m4-3a4 4 0 1 0 8 0 4 4 0 1 0-8 0Z",
  settings: "m10 2-.5 2.4-2 .9L5.4 4 3 7.8l1.8 1.6v2.1L2.5 13l1.6 4.1 2.6-.2 1.6 1.5.2 2.6 4.4.7 1-2.4 2-.8 2.2 1.2 3-3.3-1.4-2.1.5-2.2 2-1.1-1.4-4.2-2.4.1-1.7-1.5-.4-2.6L10 2ZM8.6 12a3.4 3.4 0 1 0 6.8 0 3.4 3.4 0 1 0-6.8 0Z",
  sync: "M20 10a8 8 0 0 0-14-3L4 10m0-6v6h6m-6 4a8 8 0 0 0 14 3l2-3m0 6v-6h-6",
  calendar: "M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM7 3v4m10-4v4M3 10h18m-14 5h3",
  clock: "M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M12 7v5l3 2",
  close: "m6 6 12 12M18 6 6 18",
  check: "m5 12 4 4L19 6",
  open: "M8 16 19 5m-9 0h9v9",
  next: "m9 5 7 7-7 7",
  up: "m5 15 7-7 7 7",
  page: "M6 3h8l5 5v13H6ZM14 3v5h5M9 12h7m-7 4h4",
  folder: "M3 5h7l2 2h9v12H3ZM3 10h18",
  inbox: "M3 13 6 5h12l3 8v6H3Zm0 0h5l1.5 3h5l1.5-3h5",
  session: "M4 5h16v14H4Zm3 4 3 3-3 3m6 0h3",
  mail: "M3 5h18v14H3Zm0 1 9 7 9-7",
  chat: "M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-5 4v-4a2 2 0 0 1-1-2V6a2 2 0 0 1 2-2Z",
  pr: "M5 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm0 0v10m0 4a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm13 0a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm0-4V9a3 3 0 0 0-3-3h-4m3-3-3 3 3 3",
  flag: "M5 21V4m0 1c5-4 9 4 15 0v9c-5 4-10-4-15 0",
};

type Glyph = keyof typeof paths;
export const icon = (name: Glyph) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
export const button = (action: string, label: string, id = "", style = "", glyph?: Glyph) =>
  `<button type="button" class="${style}" data-action="${action}" data-id="${h(id)}">${glyph ? icon(glyph) : ""}${h(label)}</button>`;
export const tool = (action: string, label: string, glyph: Glyph, id = "", style = "") =>
  `<button type="button" class="icon ${style}" data-action="${action}" data-id="${h(id)}" title="${h(label)}" aria-label="${h(label)}">${icon(glyph)}</button>`;
export function external(url: string, title: string): string {
  return /^https:\/\//i.test(url) ? `<a href="${h(url)}" rel="noopener noreferrer" target="_blank">${h(title)}${icon("open")}</a>` : "";
}
export const prettyDate = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const time = (date: string) => new Date(date).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
export function ago(at: number): string {
  const mins = Math.floor((Date.now() - at) / 60000);
  return mins < 1 ? "Just now" : mins < 60 ? `${mins}m ago` : mins < 1440 ? `${Math.floor(mins / 60)}h ago` : `${Math.floor(mins / 1440)}d ago`;
}
export const rank = { high: 0, normal: 1, low: 2 };
export const priorityOrder = (a: Task, b: Task) => rank[a.priority] - rank[b.priority];
export const pending = (task: Task, today: string) => task.status === "waiting" && !!task.followUp && task.followUp <= today;
const scores = { urgent: 0, action: 1, update: 2, misc: 3 };
const glyphs = { PR: "pr", Copilot: "session", Teams: "chat", Mail: "mail", Meeting: "calendar", S360: "flag" } as const;

export function level(c: Card): Level {
  if (c.quiet) return "misc";
  const settled = c.parts.find(p => p.resolved);
  const active = c.parts.filter(p => (!settled || p.at > settled.at) && c.acknowledged?.[p.id] !== p.version);
  if (!active.length) return "update";
  return active.reduce<Level>((best, p) => scores[p.level] < scores[best] ? p.level : best, c.watch ? "action" : "misc");
}

export const visible = (card: Card, today: string) => !card.dismissed && card.later <= today;
export const attention = (s: Snapshot) => s.cards.filter(c => visible(c, s.today) && scores[level(c)] <= 1)
  .sort((a, b) => scores[level(a)] - scores[level(b)] || b.changed - a.changed);
export const attentionCount = (s: Snapshot) => attention(s).length + s.tasks.filter(t => pending(t, s.today)).length;
export const empty = (message: string) => `<p class="empty">${h(message)}</p>`;
export const projectOf = (s: Snapshot, id: string) => s.projects.find(p => p.id === id);
const nextDue = (t: Task) => t.status === "waiting" ? t.followUp || t.due : t.due;

function pullStatus(s: Snapshot, url: string): string {
  const pr = s.progress.pulls[url];
  if (!pr) return s.settings.dailyReview && url in s.trackedPulls ? `<span class="stamp">Not checked</span>` : "";
  const stale = !s.settings.dailyReview || pr.checked < s.progress.checked;
  const stamp = new Date(pr.checked).toLocaleString();
  return `<span class="pr-status ${stale ? "stale" : ""}" title="Last checked ${h(stamp)}">${stale ? "Last known: " : ""}${h(pr.status)}</span>`;
}

export function references(s: Snapshot, links: Reference[], caveat = ""): string {
  if (!links.length) return "";
  const items = links.map(link => "document" in link
    ? button("document", link.label, link.document, "text", "page")
    : `<span>${external(link.url, link.label)}${pullStatus(s, link.url)}</span>`);
  return `<div class="refs">${items.join("")}${caveat ? `<span class="caveat">${h(caveat)}</span>` : ""}</div>`;
}

export function workContext(s: Snapshot, info: WorkContext) {
  return `${info.subject ? `<small class="subject">${h(info.subject)}</small>` : ""}${references(s, info.links, info.caveat)}`;
}

function taskRow(s: Snapshot, t: Task, previous?: Task): string {
  const checked = t.status === "done";
  const due = nextDue(t);
  const project = projectOf(s, t.project);
  const linked = s.cards.filter(c => t.links.includes(c.id)).sort((a, b) => b.changed - a.changed)[0];
  const recent = linked?.parts[0];
  const context = s.taskContext[t.id];
  const note = t.knowledgeKey ? "" : t.notes.split("\n")[0];
  const meta = [
    project?.title, t.status === "waiting" ? `Waiting for ${t.waitingFor}` : "",
    context.links.length && context.subject ? context.subject : recent ? `${recent.source}: ${recent.detail}` : note,
  ].filter(Boolean).join(" · ");
  return `<div class="row task ${checked ? "done" : ""}">
    <button class="tick" data-action="done" data-id="${h(t.id)}" role="checkbox" aria-checked="${checked}" aria-label="${h(t.title)}">${checked ? icon("check") : ""}</button>
    <div class="task-copy">
      <button class="body" data-action="task" data-id="${h(t.id)}">
        <strong>${t.priority === "high" && !checked ? '<span class="priority" title="High priority"></span>' : ""}${h(t.title)}</strong>
        ${meta ? `<small class="subject" title="${h(meta)}">${h(meta)}</small>` : ""}
        ${t.lastUpdate ? `<small class="subject latest" title="${h(t.lastUpdate.text)}">Update · ${h(t.lastUpdate.text)}</small>` : ""}
      </button>
      ${references(s, context.links, context.caveat)}
    </div>
    ${t.autoPlanned ? `<span class="auto-pick" title="Planned by Devis. Edit to keep it in future plans." aria-label="Planned by Devis">${icon("ask")}</span>` : ""}
    ${due && !checked ? `<span class="due ${due < s.today ? "late" : ""}">${due === s.today ? "Due today" : prettyDate(due)}</span>` : ""}
    ${checked ? "" : button("status", "Update", t.id, "mini update-task", "chat")}
    ${previous && previous.priority === t.priority ? tool("up", "Move up", "up", t.id, "on-hover") : ""}
    ${checked ? "" : t.planned ? tool("planned", "Take out of today's plan", "close", t.id, "on-hover") : button("planned", "Today", t.id, "soft mini", "plus")}
  </div>`;
}

export function taskList(s: Snapshot, tasks: Task[], blank: string): string {
  return tasks.length ? tasks.sort(priorityOrder).map((t, i, all) => taskRow(s, t, all[i - 1])).join("") : empty(blank);
}

const statusLabel = { working: "Working", input: "Needs input", ready: "New reply", failed: "Failed", stopped: "Stopped", recent: "Recent" };
export function sessionAction(s: Snapshot, card: Card, compact = false): string {
  const client = card.sessionLink ? "Copilot Desktop" : s.settings.hooks && card.parts[0].client;
  if (!client) return "";
  const label = `Open in ${client}`;
  return compact ? tool("open-session", label, "open", card.id, "jump") : button("open-session", label, card.id, "soft", "open");
}

export function cardRow(s: Snapshot, card: Card, newTurns?: Set<string>): string {
  const item = card.parts[0];
  const pr = card.parts.find(p => p.source === "PR");
  const linked = s.tasks.find(t => t.links.includes(card.id));
  const title = item.session ? item.title : linked?.title ?? pr?.title ?? item.title;
  const sources = item.client || [...new Set(card.parts.map(p => p.source))].join(" + ");
  const status = item.session;
  const priority = level(card);
  const label = card.later > s.today ? `Until ${prettyDate(card.later)}` : card.dismissed ? "Filed" : status ? statusLabel[status] :
    priority === "urgent" ? "Urgent" : ago(card.changed);
  return `<div class="row ${priority} ${newTurns?.has(card.id) ? "arrived" : ""}">
    <button class="body signal" data-action="card" data-id="${h(card.id)}">
      <span class="glyph">${icon(glyphs[pr?.source ?? item.source])}</span>
      <span class="truncate"><strong>${h(title)}</strong><small>${h(sources)} · ${h(status === "recent" ? ago(item.at) : item.detail)}</small></span>
    </button>
    <span class="stamp ${status || priority}">${h(label)}</span>
    ${status ? sessionAction(s, card, true) : ""}
    ${visible(card, s.today) && scores[priority] <= 1 ? button("acknowledge", "Done", card.id, "mini acknowledge", "check") : tool("card", "Review update", "next", card.id)}
  </div>`;
}

function needs(s: Snapshot, arrived: Set<string>, limit?: number) {
  const requests = attention(s);
  const due = s.tasks.filter(t => pending(t, s.today)).sort((a, b) => a.followUp.localeCompare(b.followUp));
  const ordered = [...requests.filter(c => level(c) === "urgent"), ...due, ...requests.filter(c => level(c) !== "urgent")];
  return ordered.slice(0, limit).map(item => "parts" in item ? cardRow(s, item, arrived) :
    `<div class="row"><button class="body" data-action="task" data-id="${h(item.id)}"><strong>Follow up · ${h(item.title)}</strong>
    <small>${h(item.waitingFor)}</small></button><span class="due late">${prettyDate(item.followUp)}</span>
    ${button("followed-up", "Done", item.id, "mini acknowledge", "check")}</div>`).join("");
}

function agenda(s: Snapshot): string {
  if (!s.settings.calendar) return button("settings", "Connect calendar", "", "text", "calendar");
  const upcoming = s.agenda.filter(e => Date.parse(e.end) > Date.now());
  const timeline = (events: Snapshot["agenda"]) => events.map(e => {
    const active = !e.allDay && Date.now() >= Date.parse(e.start) && Date.now() < Date.parse(e.end);
    return `<div class="event ${active ? "current" : ""}"><time>${e.allDay ? "All day" : time(e.start)}</time>
      <div>${external(e.url, e.subject) || h(e.subject)}${e.allDay ? "" : `<small>${active ? "Now · " : ""}Until ${time(e.end)}</small>`}</div></div>`;
  }).join("");
  const past = s.agenda.filter(e => !upcoming.includes(e));
  return (upcoming.length ? timeline(upcoming) : empty(s.syncing ? "Reading your schedule…" : "Nothing else scheduled.")) +
    (past.length ? `<details><summary>Earlier (${past.length})</summary>${timeline(past)}</details>` : "");
}

export const header = (title: string, count: number | null, action = "") =>
  `<div class="section-head"><h2>${h(title)}</h2>${count === null ? "" : `<span class="count">${count}</span>`}${action}</div>`;

function checkIn(s: Snapshot) {
  if (!s.settings.dailyReview) return "";
  const today = s.progress.days.find(d => d.day === s.today);
  const latest = s.progress.days.find(d => d.summary);
  const status = s.reviewing ? "Checking project activity…" : today?.problem ? "Summary unavailable. Open history for activity." :
    today ? `${today.events.length} update${today.events.length === 1 ? "" : "s"} today` : "No activity recorded today.";
  return `<section class="check-in">${header("Daily check-in", null, button("history", "History", "", "text", "clock"))}
    ${latest?.summary ? `<small>${latest === today ? "Today" : prettyDate(latest.day)}</small><p>${h(latest.summary)}</p>` : ""}
    <small role="status">${h(status)}</small>
    ${!s.reviewing && !today?.summary ? button("review", "Review now", "", "text", "ask") : ""}
  </section>`;
}

const connected = (s: Snapshot) => s.settings.calendar || s.settings.teams || s.settings.mail || s.settings.orgs.length || s.settings.s360 || s.settings.hooks;

export function today(s: Snapshot, arrived: Set<string>): string {
  const mine = s.tasks.filter(t => t.planned && t.status !== "done");
  const total = attentionCount(s);
  const midnight = new Date(`${s.today}T00:00:00`).getTime();
  const background = s.cards.filter(c => c.parts[0].session && visible(c, s.today) && level(c) === "update"
    && (c.parts[0].session !== "recent" || c.parts[0].at >= midnight))
    .sort((a, b) => Number(!!b.parts[0].client) - Number(!!a.parts[0].client) || b.changed - a.changed);
  const planned = s.planDate === s.today;
  const day = new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
  return `<div class="content">
    <div class="headline"><div><h1>Today</h1><p class="date">${h(day)}</p></div>
      <div class="actions">${button("plan", planned ? "Edit plan" : "Plan today", "", "outline", "calendar")}${button("new", "New task", "today", "primary", "plus")}</div>
    </div>
    <section>${header("My plan", mine.length, button("plan-chat", mine.length ? "Adjust with Devis" : "Plan with Devis", "", "text", "ask"))}
      ${s.planning.running || (s.reviewing && !planned && s.settings.autoPlan) ? `<p class="planning" role="status">${icon("ask")} Planning from your workspace…</p>` : ""}
      ${s.planning.problem ? `<div class="planning warning" role="alert">${h(s.planning.problem)}${button("retry-plan", "Retry", "", "text", "sync")}</div>` : ""}
      <div class="surface">${!mine.length && s.planning.running ? "" : taskList(s, mine, "Choose from your backlog or tell Devis what to focus on.")}
        <form id="quick" class="quick">${icon("plus")}<input aria-label="Add to my plan" name="title" placeholder="Add to my plan" required maxlength="300" autocomplete="off"><kbd>Enter</kbd></form>
      </div>
    </section>
    <section class="needs">${header("Needs you", total, total > 3 ? '<a href="#inbox/action">See all</a>' : "")}
      ${needs(s, arrived, 3) || empty(connected(s) ? "No outstanding requests here." : "Connect your sources to see requests here.")}
    </section>
    ${background.length ? `<section>${header("Copilot activity", background.length, '<a href="#inbox/sessions">View all</a>')}
      ${background.slice(0, 5).map(c => cardRow(s, c, arrived)).join("")}</section>` : ""}
  </div>`;
}

export function overview(s: Snapshot): string {
  const waiting = s.tasks.filter(t => t.status === "waiting").sort((a, b) => (a.followUp || "9999").localeCompare(b.followUp || "9999"));
  return `<section>${header("Schedule", null, button("library", "Workspace notes", "", "text", "page"))}${agenda(s)}</section>
    ${checkIn(s)}
    ${waiting.length ? `<section>${header("Waiting for", waiting.length)}
      ${waiting.map(t => `<button class="body waiting" data-action="task" data-id="${h(t.id)}">
        <strong>${h(t.waitingFor)}</strong><small>${h(t.title)}${t.followUp ? ` · ${prettyDate(t.followUp)}` : ""}</small></button>`).join("")}
    </section>` : ""}
    ${!connected(s) ? button("settings", "Connect sources", "", "text", "settings") : ""}`;
}

export function inbox(s: Snapshot, tab: string, arrived: Set<string>): string {
  const groups = [
    ["action", "Needs you"], ["updates", "Updates"], ["sessions", "Sessions"], ["misc", "Misc"], ["later", "Later"], ["filed", "Filed"],
  ];
  if (!groups.some(g => g[0] === tab)) tab = "action";
  const cards = s.cards.filter(c => {
    if (tab === "filed") return c.dismissed;
    if (tab === "later") return !c.dismissed && c.later > s.today;
    if (!visible(c, s.today)) return false;
    if (tab === "sessions") return !!c.parts[0].session;
    if (tab === "updates") return level(c) === "update" && !c.parts[0].session;
    return tab === "misc" ? level(c) === "misc" : scores[level(c)] <= 1;
  }).sort((a, b) => scores[level(a)] - scores[level(b)] || b.changed - a.changed);
  return `<div class="content"><div class="headline"><h1>Inbox</h1>${button("settings", "Sources", "", "outline", "settings")}</div>
    <div class="tabs">${groups.map(([key, label]) => `<a class="${tab === key ? "selected" : ""}" href="#inbox/${key}">${label}</a>`).join("")}</div>
    <div class="surface inbox">${(tab === "action" ? needs(s, arrived) : cards.map(c => cardRow(s, c, arrived)).join("")) || empty(tab === "sessions" && !s.settings.hooks ?
      "Enable local Copilot hooks in Sources to follow sessions." : "Nothing here right now.")}</div></div>`;
}

export function projects(s: Snapshot, selected: string, filter: string, lastVisit: number): string {
  const current = projectOf(s, selected);
  const context = current?.folder ? s.knowledge.find(c => c.folder === current.folder) : null;
  const list = s.tasks.filter(t => current ? t.project === current.id : selected !== "loose" || !t.project);
  const open = list.filter(t => t.status !== "done");
  const cards = s.cards.filter(c => list.some(t => t.links.includes(c.id))).sort((a, b) => b.changed - a.changed);
  const changed = lastVisit ? cards.filter(c => c.changed > lastVisit) : [];
  const pulls = Object.keys(s.trackedPulls).filter(url => current && s.trackedPulls[url] === (current.folder || current.id));
  const filters: [string, string, Task[]][] = [
    ["active", "Ongoing", open.filter(t => t.status !== "backlog")],
    ["backlog", "Backlog", open.filter(t => t.status === "backlog")],
    ["done", "Done", list.filter(t => t.status === "done")],
  ];
  const choice = filters.find(f => f[0] === filter) ?? filters[0];
  const projectLink = (id: string, title: string, count: number) =>
    `<a class="${id === selected ? "selected" : ""}" href="#projects/${id}/active">${icon(id === "all" || id === "loose" ? "page" : "folder")}<span class="truncate">${h(title)}</span><small>${count}</small></a>`;
  const topics = [
    ["Next steps", context?.next], ["Open questions", context?.questions],
    ["Progress", context?.progress], ["Decisions", context?.decisions],
  ] as const;
  return `<div class="projects">
      <div class="project-nav">
        ${header("Projects", null)}
        ${projectLink("all", "All work", s.tasks.filter(t => t.status !== "done").length)}
        ${projectLink("loose", "Standalone", s.tasks.filter(t => !t.project && t.status !== "done").length)}
        <hr>${s.projects.map(p => projectLink(p.id, p.title, s.tasks.filter(t => t.project === p.id && t.status !== "done").length)).join("")}
        ${button("project", "New project", "", "text", "plus")}
        ${button("library", "Workspace notes", "", "text", "page")}
      </div>
      <div class="content">
        <div class="headline"><h1>${h(current?.title ?? (selected === "loose" ? "Standalone" : "All work"))}</h1>
          <div class="actions">${current ? button("project", "Edit", current.id, "outline") : ""}${button("new", "New task", choice[0], "primary", "plus")}</div>
        </div>
        ${current ? `<section class="project-intro">
          <p>${h(current.goal || context?.goal || "")}</p>
          ${context ? references(s, context.links) : ""}
          ${lastVisit ? `<small>Last visit ${ago(lastVisit)} · ${changed.length} new linked updates${context && context.updated > lastVisit ? " · Knowledge changed" : ""}</small>` : ""}
          ${changed.slice(0, 3).map(c => cardRow(s, c)).join("")}
        </section>` : ""}
        <div class="tabs">${filters.map(([id, label, tasks]) => `<a class="${id === choice[0] ? "selected" : ""}" href="#projects/${selected}/${id}">${label} <span>${tasks.length}</span></a>`).join("")}</div>
        <section class="surface">${taskList(s, choice[2], choice[0] === "backlog" ? "Add a task to revisit later." : "No tasks in this view.")}</section>
        ${current && (s.settings.dailyReview || list.some(t => t.lastUpdate)) ? `<section>${header("Project activity", null, button("history", "Last 7 days", current.id, "text", "clock"))}
          ${list.filter(t => t.lastUpdate).sort((a, b) => b.lastUpdate!.at - a.lastUpdate!.at).slice(0, 3)
            .map(t => `<p class="project-update"><time>${ago(t.lastUpdate!.at)}</time> ${h(t.lastUpdate!.text)}</p>`).join("")}
          ${s.settings.dailyReview ? pulls.map(url => {
            const pr = s.progress.pulls[url];
            return `<div class="pr-check">${external(url, `PR ${url.split("/").at(-1)}${pr ? ` · ${pr.title}` : ""}`)}
              ${pullStatus(s, url)}${pr ? `<time>Checked ${ago(pr.checked)}</time>` : ""}</div>`;
          }).join("") || empty("No PRs linked to current work.") : ""}</section>` : ""}
        ${context ? `<section>${header("Resume context", null)}
          <small>Knowledge · ${context.asOf ? `As of ${h(context.asOf)}` : `Edited ${ago(context.updated)}`} · Not live status</small>
          ${topics.map(([label, points]) => points?.length ? `<details ${label === "Next steps" ? "open" : ""}><summary>${label}</summary>
            ${points.map((point, index) => `<div class="note-line"><span>${h(point)}</span>${label === "Next steps" ? tool("step", "Make a task", "plus", String(index)) : ""}</div>`).join("")}</details>` : "").join("")}
          </section>` : current?.folder ? empty("Knowledge unavailable. Check the workspace folder.") : ""}
        ${current && cards.length ? `<section>${header("Linked activity", cards.length)}${cards.map(c => cardRow(s, c)).join("")}</section>` : ""}
      </div>
    </div>`;
}
