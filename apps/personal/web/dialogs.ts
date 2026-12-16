import type { Card, DevisReply, PlanPreview, Project, Snapshot, Task } from "../contracts.js";
import { ago, button, empty, external, h, icon, level, pending, prettyDate, priorityOrder, sessionAction, tool, workContext } from "./view.js";

export function sheet(title: string, content: string, form = "", submit = "", left = ""): string {
  return `<div class="sheet-title"><h2 id="sheet-title">${h(title)}</h2>${tool("close", "Close", "close")}</div>
    <form data-form="${form}"><div class="sheet-body">${content}<p id="error" role="alert" hidden></p></div>
    ${submit ? `<footer>${left}<span></span>${button("close", "Cancel", "", "text")}<button class="primary">${h(submit)}</button></footer>` : ""}</form>`;
}

const options = (list: string[][], id: string) => list.map(([value, title]) =>
  `<option value="${h(value)}"${id === value ? " selected" : ""}>${h(title)}</option>`).join("");
const check = (name: string, title: string, checked: boolean, description = "") =>
  `<label class="option"><input type="checkbox" name="${name}" ${checked ? "checked" : ""}><span>${h(title)}${description ? `<small>${h(description)}</small>` : ""}</span></label>`;
const hidden = (name: string, value: string) => `<input type="hidden" name="${name}" value="${h(value)}">`;

export function taskEditor(s: Snapshot, task: Partial<Task>, card = ""): string {
  const links = s.cards.filter(c => task.links?.includes(c.id));
  return sheet(task.id ? "Task" : "New task", `
    ${hidden("id", task.id || "")}${hidden("card", card)}
    <label>Task<input name="title" value="${h(task.title ?? "")}" placeholder="What needs to move forward?" maxlength="300" required autofocus></label>
    ${task.lastUpdate ? `<div><small>Last update · ${ago(task.lastUpdate.at)}</small>${h(task.lastUpdate.text)}</div>` : ""}
    ${task.id ? workContext(s, s.taskContext[task.id]) : ""}
    <div class="fields">
      <label>Project<select name="project">${options([["", "Standalone"], ...s.projects.map(p => [p.id, p.title])], task.project ?? "")}</select></label>
      <label>Priority<select name="priority">${options([["high", "High"], ["normal", "Normal"], ["low", "Low"]], task.priority ?? "normal")}</select></label>
      <label>Status<select name="status">${options([["backlog", "Backlog"], ["active", "In progress"], ["waiting", "Waiting"], ["done", "Done"]], task.status ?? "active")}</select></label>
      <label>Due date<input type="date" name="due" value="${h(task.due ?? "")}"></label>
    </div>
    <div class="fields" id="waiting" ${task.status !== "waiting" ? "hidden" : ""}>
      <label>Waiting for<input name="waitingFor" maxlength="200" placeholder="Person or dependency" value="${h(task.waitingFor ?? "")}"></label>
      <label>Follow up on<input type="date" name="followUp" value="${h(task.followUp ?? "")}"></label>
    </div>
    ${check("planned", "In my plan", !!task.planned)}
    <label>Next step or notes<textarea name="notes" maxlength="4000" rows="4" placeholder="Leave yourself a way back in.">${h(task.notes ?? "")}</textarea></label>
    ${links.length ? `<h3>Linked activity</h3>${links.map(c => `<div class="inline">
      ${button("card", c.parts[0].title, c.id, "text truncate")}${tool("unlink", "Unlink", "close", c.id)}</div>`).join("")}` : ""}
    `, "task", "Save task", task.id ? button("delete", "Delete", task.id, "text danger") : "");
}

export function projectEditor(s: Snapshot, project?: Project, folder = ""): string {
  const free = s.knowledge.filter(k => !s.projects.some(p => p.id !== project?.id && p.folder === k.folder));
  const context = free.find(c => c.folder === (project?.folder ?? folder));
  const choices = [["", "No linked folder"], ...free.map(c => [c.folder, c.folder])];
  if (project?.folder && !context) choices.push([project.folder, `${project.folder} (unavailable)`]);
  return sheet(project ? "Edit project" : "New project", `
    ${hidden("id", project?.id ?? "")}
    <label>Project name<input name="title" value="${h(project?.title ?? context?.title ?? "")}" maxlength="160" required autofocus></label>
    <label>Goal<textarea rows="3" name="goal" maxlength="1000" placeholder="What outcome are you working toward?">${h(project?.goal ?? "")}</textarea></label>
    <label>Knowledge<select name="folder">${options(choices, project?.folder || folder)}</select></label>
    <small>${s.workspace ? "The README supplies the goal when blank. Only a status update you confirm writes to its Progress section." : "Connect your workspace in Settings to link a local project."}</small>
    `, "project", "Save project");
}

export function planEditor(s: Snapshot): string {
  const entries = s.tasks.filter(t => t.status !== "done").sort(priorityOrder);
  const suggested = (t: Task) => !t.planned && (pending(t, s.today) || (!!t.due && t.due <= s.today) || (t.priority === "high" && t.status !== "waiting"));
  const list = (tasks: Task[], label: string) => tasks.length ? `<h3>${label}</h3>${tasks.map(t => `
    <div class="plan-choice"><label class="option">
      <input name="chosen" type="checkbox" value="${h(t.id)}" ${t.planned ? "checked" : ""}>
      <span>${h(t.title)}<small>${h([
        s.projects.find(p => p.id === t.project)?.title, pending(t, s.today) ? "Follow up" : "",
        t.due ? `Due ${prettyDate(t.due)}` : "", t.priority === "high" ? "High priority" : "",
      ].filter(Boolean).join(" · "))}</small></span>
    </label>${workContext(s, s.taskContext[t.id])}</div>`).join("")}` : "";
  return sheet("Plan today", `<p>Keep what still matters. Only the tasks you select will be in your plan.</p>
    ${list(entries.filter(t => t.planned), "Carried forward")}
    ${list(entries.filter(suggested), "Worth considering")}
    ${list(entries.filter(t => !t.planned && !suggested(t)), "Other work")}
    ${entries.length ? "" : button("new", "Add your first task", "today", "soft", "plus")}
    `, "plan", "Set my plan");
}

export function recoveryList(s: Snapshot): string {
  const groups = new Map<string, Snapshot["removed"]>();
  for (const item of s.removed) {
    if (!groups.has(item.batch)) groups.set(item.batch, []);
    groups.get(item.batch)!.push(item);
  }
  return `<small>Kept on this device for 30 days. Restoring keeps your other tasks.</small>` +
    [...groups].map(([batch, items]) => `<div class="recovery">
      <div class="inline"><small>${items[0].deleted ? "Deleted" : "Removed from Today"} · ${ago(items[0].at)}</small>
        ${items.length > 1 ? button("recover", "Restore all", batch, "text mini") : ""}</div>
      ${items.map(item => `<div class="inline"><div>${h(item.title)}
        <small>${h([item.project, item.planned ? "Back to Today" : "Back to Projects"].filter(Boolean).join(" · "))}</small></div>
        ${button("recover", "Restore", item.id, "soft mini")}</div>`).join("")}
    </div>`).join("");
}

export function askEditor(): string {
  return `<div class="chat-head">${icon("ask")}<h2>Ask Devis</h2>${tool("clear-chat", "New conversation", "plus")}</div>
    <form id="ask" data-form="ask">
      <div id="thread">
        <div id="conversation" role="log"></div>
        <p class="welcome">Plan your day or record an update here. Delegate work to a new Copilot Desktop session.</p>
        <div id="proposal"></div>
      </div>
      <div class="composer">
        <div id="target"></div>
        <textarea name="question" aria-label="Message Devis" maxlength="1200" rows="3" required placeholder="Ask about my day or change my plan…"></textarea>
        <div class="chat-actions">${button("prepare-handoff", "Delegate", "", "text", "session")}
          <button class="primary" title="Enter to send · Shift+Enter for a new line · Win+H to dictate">Send${icon("up")}</button>
        </div>
      </div>
    </form>`;
}

export function replyPreview(s: Snapshot, result: DevisReply): string {
  if (result.plan) return planPreview(s, result.plan);
  const discard = button("discard-plan", "Discard", "", "text");
  if (result.recover) return `<h3>Recently removed</h3>${recoveryList(s)}${button("discard-plan", "Close", "", "text")}`;
  const { update, handoff } = result;
  if (update) return `<h3>${h(update.task)}</h3>
    <small>${h(update.day)} · ${update.document ? `${h(update.document)} → Progress` : "Devis only · No linked Knowledge folder"}</small>
    <textarea name="entry" aria-label="Progress entry" maxlength="600" rows="4">${h(update.entry)}</textarea>
    <div class="actions">${button("save-status", "Save update", update.token, "primary", "check")}${discard}</div>`;
  if (handoff) return `<h3>New Copilot Desktop session</h3><small>${h(handoff.workspace)} · Interactive</small>
    <p class="assignment">${h(handoff.request)}</p>
    <small>Desktop uses a launcher chat to open the folder. Only the new session receives this assignment.</small>
    <div class="actions">${button("delegate", "Start in Copilot", handoff.token, "primary", "open")}${discard}</div>`;
  return "";
}

export function planPreview(s: Snapshot, plan: PlanPreview): string {
  const rows = plan.items.map(item => {
    const meta = [item.project, `${item.priority} priority`, item.due && `Due ${prettyDate(item.due)}`].filter(Boolean);
    return `<li>${item.previous ? `<del>${h(item.previous)}</del> ` : ""}${h(item.title)}<small>${h(meta.join(" · "))}</small>
      ${workContext(s, item.context)}</li>`;
  });
  return `<h3>Proposed plan</h3>${rows.length ? `<ol>${rows.join("")}</ol>` : "<p>No tasks scheduled for today.</p>"}
    ${plan.removed.length ? `<small>Off today's plan, not deleted:</small><ul>${plan.removed.map(t => `<li>${h(t)}</li>`).join("")}</ul>` : ""}
    <div class="actions">${button("apply-plan", "Apply to Today", plan.token, "primary", "check")}${button("discard-plan", "Discard", "", "text")}</div>`;
}

export function history(s: Snapshot, project?: Project): string {
  const days = s.progress.days.map(day => {
    const events = day.events.filter(e => !project || e.project === (project.folder || project.id));
    if (!events.length) return "";
    return `<article><h3>${day.day === s.today ? "Today" : prettyDate(day.day)}</h3>
      ${!project && day.summary ? `<p class="answer">${h(day.summary)}</p>` : ""}
      ${!project && day.problem ? `<small class="danger">${h(day.problem)}</small>` : ""}
      ${events.map(event => {
        const stamp = new Date(event.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
        const name = project ? "" : s.projects.find(p => (p.folder || p.id) === event.project)?.title || event.project;
        const card = event.card && s.cards.find(c => c.id === event.card);
        const task = s.tasks.find(t => t.id === (event.task || event.key));
        const link = event.url ? external(event.url, event.text) : card ? button("card", event.text, card.id, "text") :
          task ? button("task", event.text, task.id, "text") : h(event.text);
        return `<div class="activity"><time>${h(stamp)}</time><div>${name ? `<small>${h(name)}</small>` : ""}${link}</div></div>`;
      }).join("")}</article>`;
  }).join("");
  return sheet(project?.title || "Daily check-in", `
    <small>Last 7 days · Latest update per item each day. A merge doesn't confirm a rollout.</small>
    ${s.progress.problem ? `<p class="warning">${h(s.progress.problem)}</p>` : ""}
    ${days || empty("No activity recorded yet.")}`);
}

export function cardDetails(s: Snapshot, card: Card): string {
  const linked = s.tasks.find(t => t.links.includes(card.id));
  const tasks = s.tasks.filter(t => t.status !== "done");
  const session = card.parts[0].session;
  const actions = linked ? button("task", `Open task · ${linked.title}`, linked.id, "primary truncate") :
    `${button("take", "Add to plan", card.id, "primary", "plus")}${button("backlog", "Save to backlog", card.id, "outline")}`;
  return sheet(session ? "Copilot activity" : "Review update", `${hidden("card", card.id)}
    ${card.parts.map(p => `<article><small>${h(p.client || p.source)} · ${ago(p.at)}</small><h3>${h(p.title)}</h3>
      <p>${h(p.detail)}</p>${external(p.url, `Open ${p.source}`)}${p.prUrl && !card.parts.some(other => other.source === "PR") ? external(p.prUrl, "Open PR") : ""}</article>`).join("")}
    ${session ? `${sessionAction(s, card) || "<small>No matching local session link available.</small>"}
      <small>${session === "recent" ? "Found in your workspace. Turn status is unavailable." : "A new reply ends one turn. Only you can mark the task done."}</small>
      <details><summary>Session details and manual link</summary><small>Runtime ID · ${h(card.id.slice(8))}</small><div class="inline">
      <input aria-label="Copilot desktop link" name="sessionLink" value="${h(card.sessionLink || "")}" placeholder="ghapp://sessions/…">
      ${button("session-link", "Save link", card.id, "outline")}</div></details>
      ${session === "ready" && s.settings.excerpts && card.parts[0].detail !== "New reply" ? `
        ${button("summary", "TL;DR with Copilot", card.id, "soft", "ask")}
        <small>Send up to 8,000 characters of this reply to Copilot, not the full conversation.</small>
        <p id="answer" class="answer" data-version="${h(card.parts[0].version)}" role="status"></p>` : ""}` : ""}
    <div class="actions">${actions}</div>
    ${!linked && tasks.length ? `<div class="inline"><select name="target" aria-label="Existing task">${options([["", "Link an existing task…"], ...tasks.map(t => [t.id, t.title])], "")}</select>
      ${button("link", "Link", card.id, "outline")}</div>` : ""}
    <hr>
    <div class="actions">
      ${card.dismissed || card.later > s.today ? button("restore", "Restore", card.id, "text") :
        button("dismiss", "File update", card.id, "text", "check") + button("later", "Tomorrow", card.id, "text", "clock")}
      ${button("quiet", card.quiet ? "Stop muting" : "Always Misc", card.id, "text")}
      ${card.quiet ? "" : button("watch", card.watch ? "Unwatch" : "Watch", card.id, "text")}
    </div>
    <small>${level(card) === "misc" ? "Misc stays out of Needs you and never interrupts." : "Filing hides this update until something changes. Watching prioritizes new updates."}</small>`);
}

export function library(s: Snapshot): string {
  return sheet("Workspace notes", `
    <p>${h(s.workspace || "Choose a workspace containing your local notes.")}</p>
    ${button("choose", s.workspace ? "Change workspace" : "Choose workspace", "", "outline", "page")}
    ${s.knowledge.length ? `<h3>Knowledge</h3>${s.knowledge.map(c => {
      const project = s.projects.find(p => p.folder === c.folder);
      return `<div class="inline"><div>${button("document", c.title, `project:${c.folder}`, "text truncate", "page")}
        <small>${c.asOf ? `As of ${h(c.asOf)}` : `Edited ${ago(c.updated)}`}</small></div>
        ${project ? button("go", "View", project.id, "soft") : button("import", "Track", c.folder, "soft", "plus")}</div>`;
    }).join("")}` : ""}
    ${s.guides.length ? `<h3>NoobsGuide</h3>${s.guides.map(name => button("document", name.replace(/\.md$/i, ""), `guide:${name}`, "text", "open")).join("")}` : ""}
    ${s.hasProjectContext ? button("document", "ProjectContext", "context", "text", "open") : ""}
    ${s.health.Context?.problem ? `<p class="danger">${h(s.health.Context.problem)}</p>` : ""}`);
}

export function preferences(s: Snapshot): string {
  const c = s.settings;
  return sheet("Settings", `
    <h3>Read-only sources</h3>
    <p>Updates are stored on this computer. Devis never posts, votes, starts a review or changes a work item.</p>
    <label>Azure DevOps organizations<input name="orgs" value="${h(c.orgs.join(", "))}" placeholder="Names separated by commas"></label>
    <small>Uses your local Azure CLI sign-in. Leave blank to pause the assigned and authored PR inbox.</small>
    ${!s.agency ? '<p class="warning">Agency was not found. Microsoft 365 and S360 need Agency on this computer.</p>' : ""}
    ${check("teams", "Teams chats and review requests", c.teams)}
    ${check("mail", "Outlook · Focused mail from people", c.mail)}
    ${check("calendar", "Calendar and meeting action items", c.calendar)}
    ${check("s360", "S360 action items", c.s360)}
    ${check("summaries", "Summarize work messages with Copilot", c.summaries, "Filter out obvious social and personal messages locally. Send remaining excerpts to Copilot for classification. Keep only work updates and direct requests.")}
    <h3>Local Copilot sessions</h3>
    ${check("hooks", "Follow Copilot activity", c.hooks, "Install a personal hook for local turn status. Read session names and launch targets from local Copilot Desktop and VS Code indexes, including today's activity in this workspace. Turn this off before uninstalling.")}
    ${check("excerpts", "Show a short reply preview", c.excerpts, "Read the last answer locally when a matching Copilot transcript is available. No prompts or full transcripts are copied.")}
    ${check("sound", "Notify me when Copilot has a reply", c.sound, "Play the system sound for alerts.")}
    <h3>Local workspace</h3>
    <small id="folder-name">${h(s.workspace || "Link Knowledge, NoobsGuide and ProjectContext.")}</small>
    <div class="actions">${button("choose", "Choose folder", "", "outline", "page")}${button("disconnect", "Disconnect", "", "text")}</div>
    <small>Only confirmed updates write to a linked Knowledge README. Chat uses task titles, schedule, recent work and short Knowledge excerpts. Devis never runs assigned work itself.</small>
    ${check("autoPlan", "Plan my day automatically", c.autoPlan, "On first open each day, send short Knowledge excerpts, open tasks, project updates and calendar times to Copilot. Keep my own picks and fill up to three spots. Devis may replace its previous picks, never delete tasks.")}
    ${check("dailyReview", "Track project progress and review my day", c.dailyReview, "Check PRs linked to tasks and next steps every 30 minutes via gh and Azure CLI. After 18:00 local time or on return, send titles and statuses to Copilot for a short check-in. Keep 7 days locally. Automatic checks never edit Knowledge.")}
    <h3>Last sync</h3>
    ${Object.entries(s.health).map(([name, status]) => `<div class="sync-info"><strong>${h(name)}</strong><small>${h(status.problem || ago(status.at))}</small></div>`).join("") || "<small>No sources have reported yet.</small>"}
    <hr><small>Closing the window keeps the planner in the system tray. Use Quit to stop it.</small>
    <div class="inline"><small>Devis Personal · ${h(s.version)}</small>${button("update", "Check for updates", "", "text")}</div>
    <div id="release" role="status">${external("https://github.com/zhiyuanliang-ms/devis/releases", "Personal builds")}</div>`, "settings", "Save settings");
}
