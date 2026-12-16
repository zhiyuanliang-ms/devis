import type { Command, DevisReply, Settings, Snapshot, Task } from "../contracts.js";
import { attentionCount, button, external, h, icon, inbox, overview, projectOf, projects, today, tool } from "./view.js";
import { askEditor, cardDetails, history, library, planEditor, preferences, projectEditor, recoveryList, replyPreview, sheet, taskEditor } from "./dialogs.js";

const page = document.querySelector<HTMLElement>("#page")!;
const tools = document.querySelector<HTMLElement>("#tools")!;
const modal = document.querySelector<HTMLDialogElement>("#sheet")!;
const toast = document.querySelector<HTMLElement>("#toast")!;
const badge = document.querySelector<HTMLElement>("#badge")!;
const dayInfo = document.querySelector<HTMLElement>("#overview")!;
document.querySelector("#assistant")!.innerHTML = askEditor();
const composer = document.querySelector<HTMLFormElement>("#ask")!;
const field = composer.querySelector<HTMLTextAreaElement>("[name=question]")!;
const conversation = composer.querySelector<HTMLElement>("#conversation")!;
const proposal = composer.querySelector<HTMLElement>("#proposal")!;
const target = composer.querySelector<HTMLElement>("#target")!;
const send = composer.querySelector<HTMLButtonElement>(".chat-actions .primary")!;
const delegate = composer.querySelector<HTMLButtonElement>("[data-action=prepare-handoff]")!;
let data: Snapshot;
let visit = { id: "", since: 0 };
let pending = false;
let refreshing = false;
let toastTimer = 0;
let assistant: AbortController | undefined;
let chatRequest: AbortController | undefined;

document.querySelector("#command")!.innerHTML = button("ask", "Ask Devis", "", "ask", "ask");
for (const [name, glyph] of [["today", "calendar"], ["projects", "folder"], ["inbox", "inbox"]] as const) {
  document.querySelector(`nav a[href="#${name}"]`)!.insertAdjacentHTML("afterbegin", icon(glyph));
}

function feedback(message: string, error = false, undo?: string) {
  const inline = modal.open && modal.querySelector<HTMLElement>("#error");
  if (inline && error) {
    inline.hidden = false;
    inline.textContent = message;
    inline.scrollIntoView({ block: "nearest" });
    return;
  }
  clearTimeout(toastTimer);
  toast.hidden = !message;
  toast.classList.toggle("error", error);
  toast.textContent = message;
  if (undo) toast.insertAdjacentHTML("beforeend", button("recover", "Undo", undo, "text"));
  toastTimer = window.setTimeout(() => { toast.hidden = true; }, undo ? 10000 : error ? 7000 : 2500);
}

function show(content: string) {
  assistant?.abort();
  modal.innerHTML = content;
  if (!modal.open) modal.showModal();
  modal.querySelector<HTMLElement>("[autofocus]")?.focus();
}

function route() {
  const [name, filter, tab] = location.hash.slice(1).split("/");
  const project = name === "projects" ? projectOf(data, filter) : undefined;
  return { name: name || "today", filter, tab, project };
}

function render(arrived = new Set<string>()) {
  const { name, filter, tab, project } = route();
  const selected = project?.id ?? (filter === "loose" ? "loose" : "all");
  const draft = page.querySelector<HTMLInputElement>("#quick input");
  const focus = document.activeElement;
  for (const anchor of document.querySelectorAll("nav a")) {
    if (anchor.getAttribute("href") === `#${name}`) anchor.setAttribute("aria-current", "page");
    else anchor.removeAttribute("aria-current");
  }
  badge.textContent = String(attentionCount(data));
  badge.hidden = badge.textContent === "0";
  const problems = Object.values(data.health).filter(v => v.problem);
  tools.innerHTML = button("library", "Workspace notes", "", "text", "page") +
    tool("refresh", data.syncing || data.reviewing ? "Refreshing" : "Refresh", "sync", "", data.syncing || data.reviewing ? "busy" : "") +
    tool("settings", "Settings", "settings", "", problems.length ? "warn" : "");
  const view = name === "inbox" ? inbox(data, filter, arrived)
    : name === "projects" ? projects(data, selected, tab, visit.since) : today(data, arrived);
  page.innerHTML = (problems.length ? button("settings", "Some updates are unavailable. Check sources", "", "warning", "sync") : "") + view;
  dayInfo.innerHTML = name === "today" ? overview(data).trim() : "";
  dayInfo.hidden = !dayInfo.childElementCount;
  if (target.dataset.task && !data.tasks.some(t => t.id === target.dataset.task)) resetDraft();
  const input = page.querySelector<HTMLInputElement>("#quick input");
  if (input && draft) {
    input.value = draft.value;
    if (focus === draft) {
      input.focus({ preventScroll: true });
      input.setSelectionRange(draft.selectionStart, draft.selectionEnd);
    }
  }
  if (focus instanceof HTMLButtonElement && focus.dataset.action && !modal.open) {
    const match = [...document.querySelectorAll<HTMLButtonElement>("button[data-action]")].find(b =>
      b.dataset.action === focus.dataset.action && b.dataset.id === focus.dataset.id);
    match?.focus({ preventScroll: true });
  }
}

async function post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`/api/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
  const response = await res.json();
  if (!res.ok) throw new Error(response.error || `Request failed (${res.status})`);
  return response;
}

async function summary(body: object) {
  const target = modal.querySelector<HTMLElement>("#answer")!;
  if (assistant && !assistant.signal.aborted) return;
  const request = assistant = new AbortController();
  target.textContent = "Summarizing…";
  try {
    const response = await post<{ answer: string }>("summary", body, request.signal);
    target.textContent = response.answer;
  } catch (error) {
    if (!request.signal.aborted) target.textContent = (error as Error).message;
  } finally {
    if (assistant === request) assistant = undefined;
  }
}

function resetDraft() {
  proposal.replaceChildren();
  target.replaceChildren();
  delete target.dataset.task;
  field.placeholder = "Ask about my day or change my plan…";
  send.innerHTML = `Send${icon("up")}`;
  delegate.hidden = false;
}

async function launch(token: string) {
  resetDraft();
  const result = document.createElement("p");
  result.className = "answer";
  result.textContent = "Opening a new folder session. Check Copilot Desktop for any approval requests.";
  conversation.append(result);
  result.scrollIntoView({ block: "nearest" });
  try {
    const { url, title } = await post<{ url: string; title: string }>("delegate", { token });
    result.innerHTML = `Sent to Copilot Desktop · <a href="${h(url)}" target="_blank" rel="noreferrer">${h(title)}${icon("open")}</a>`;
  } catch (error) {
    result.textContent = (error as Error).message;
    result.classList.add("danger");
  }
}

async function ask(direct = false) {
  if (chatRequest || !data) return;
  const question = field.value.trim();
  if (!question) return field.focus();
  const request = chatRequest = new AbortController();
  const task = target.dataset.task;
  const history = [...conversation.querySelectorAll("[data-replied]")].slice(-3).map(item => ({
    request: item.querySelector(".request")!.textContent, reply: item.querySelector(".answer")!.textContent,
  }));
  const token = proposal.querySelector<HTMLButtonElement>("[data-action=apply-plan]")?.dataset.id;
  const turn = document.createElement("div");
  const title = data.tasks.find(t => t.id === task)?.title;
  turn.innerHTML = `${title ? `<small>Update · ${h(title)}</small>` : ""}<p class="request">${h(question)}</p><p class="answer">Thinking…</p>`;
  const reply = turn.querySelector<HTMLElement>(".answer")!;
  conversation.append(turn);
  proposal.inert = send.disabled = delegate.disabled = true;
  field.value = "";
  field.focus();
  reply.scrollIntoView({ block: "nearest" });
  try {
    const result = await post<DevisReply>("ask", { question, token, history, task, delegate: direct }, request.signal);
    if (request.signal.aborted) return;
    reply.textContent = result.answer;
    if (!task && !result.handoff && !result.update) turn.dataset.replied = "";
    const preview = replyPreview(data, result);
    if (preview) {
      proposal.innerHTML = preview;
      if (result.plan) field.placeholder = "Refine the draft or ask another question…";
    }
    (preview ? proposal : reply).scrollIntoView({ block: "nearest" });
  } catch (error) {
    if (!request.signal.aborted) {
      reply.textContent = (error as Error).message;
      reply.classList.add("danger");
      if (!field.value) field.value = question;
      reply.scrollIntoView({ block: "nearest" });
    }
  } finally {
    if (chatRequest === request) {
      proposal.inert = send.disabled = delegate.disabled = false;
      chatRequest = undefined;
    }
  }
}

function accept(next: Snapshot) {
  if (data && next.revision < data.revision) return;
  const arrived = new Set<string>();
  if (data) {
    for (const card of next.cards) {
      if (card.parts[0].session === "ready" && data.cards.find(c => c.id === card.id)?.changed !== card.changed) arrived.add(card.id);
    }
  }
  data = next;
  render(arrived);
}

function changeFeedback(before: Snapshot, message?: string) {
  const latest = data.removed[0];
  if (latest && !before.removed.some(item => item.batch === latest.batch)) {
    const count = data.removed.filter(item => item.batch === latest.batch).length;
    feedback(latest.deleted ? "Task deleted" : count > 1 ? `${count} tasks removed from Today` : "Removed from Today", false, latest.batch);
  } else if (message) feedback(message);
}

async function change(command: Command, close = true, message?: string) {
  const before = data;
  accept(await post<Snapshot>("change", command));
  if (close) modal.close();
  changeFeedback(before, message);
}

function visitPage() {
  const project = route().project;
  if (project?.id !== visit.id) {
    visit = { id: project?.id ?? "", since: project?.visited ?? 0 };
    if (project) void change({ kind: "visit", id: project.id }, false).catch(error => feedback(error.message, true));
  }
  render();
}

async function poll() {
  if (refreshing) return;
  refreshing = true;
  try {
    const res = await fetch(`/api/desk?revision=${data?.revision ?? 0}&day=${data?.today ?? ""}`, { signal: AbortSignal.timeout(8000) });
    if (res.status === 204) return;
    if (!res.ok) throw new Error(`Refresh failed (${res.status})`);
    const first = !data;
    accept(await res.json());
    if (first) visitPage();
  } catch (error) {
    feedback(`Cannot refresh the local planner: ${(error as Error).message}`, true);
  } finally {
    refreshing = false;
  }
}

function freshTask(title: string, planned: boolean, backlog = false): Task {
  return {
    id: "", project: route().project?.id ?? "", title, notes: "", priority: "normal", planned,
    status: backlog ? "backlog" : "active", waitingFor: "", followUp: "", due: "", changed: 0, links: [],
  };
}

async function click(action: string, id: string) {
  const task = data.tasks.find(t => t.id === id);
  const card = data.cards.find(c => c.id === id);
  switch (action) {
    case "refresh":
      accept(await post<Snapshot>("refresh", {}));
      return;
    case "history": return show(history(data, projectOf(data, id)));
    case "review":
      accept(await post<Snapshot>("review", {}));
      return;
    case "settings": return show(preferences(data));
    case "update": {
      const output = modal.querySelector<HTMLElement>("#release")!;
      output.textContent = "Checking the personal release channel…";
      try {
        const { release } = await post<{ release: { version: string; url: string } | null }>("update", {});
        if (!release) output.textContent = "No personal release published yet.";
        else if (data.version === release.version) output.textContent = "You're up to date.";
        else output.innerHTML = external(release.url, `Latest personal installer · ${release.version}`);
      } catch (error) {
        output.innerHTML = external("https://github.com/zhiyuanliang-ms/devis/releases", "Browse personal builds");
        throw error;
      }
      return;
    }
    case "library": return show(library(data));
    case "choose":
    case "disconnect": {
      accept(await post<Snapshot>("workspace", { remove: action === "disconnect" }));
      const root = modal.querySelector("#folder-name");
      if (root) {
        root.textContent = data.workspace || "No workspace selected.";
        modal.querySelector<HTMLInputElement>("[name=autoPlan]")!.checked = data.settings.autoPlan;
        modal.querySelector<HTMLInputElement>("[name=dailyReview]")!.checked = data.settings.dailyReview;
      } else show(library(data));
      return;
    }
    case "document": return void await post("document", { id });
    case "plan": return show(planEditor(data));
    case "retry-plan":
      accept(await post<Snapshot>("plan/retry", {}));
      return;
    case "apply-plan": {
      const before = data;
      accept(await post<Snapshot>("plan/apply", { token: id }));
      resetDraft();
      location.hash = "today";
      return changeFeedback(before, "Plan updated");
    }
    case "removed": return show(sheet("Recently removed", recoveryList(data)));
    case "recover": {
      const item = data.removed.find(r => r.id === id || r.batch === id);
      if (!item) throw new Error("This item is no longer in Recently removed.");
      await change({ kind: "recover", id });
      if (proposal.querySelector("[data-action=recover]")) resetDraft();
      if (item.planned) location.hash = "today";
      return feedback(item.planned ? "Restored to Today" : "Restored to Projects");
    }
    case "status":
      if (!task) break;
      if (chatRequest || proposal.childElementCount) throw new Error("Finish or discard the current draft first.");
      if (field.value.trim() && target.dataset.task !== id) throw new Error("Send or clear your message before switching tasks.");
      target.dataset.task = id;
      target.innerHTML = `<span class="truncate" title="${h(task.title)}">Update · ${h(task.title)}</span>${tool("discard-plan", "Cancel update", "close")}`;
      field.placeholder = "What changed? What's still pending?";
      send.textContent = "Draft update";
      delegate.hidden = true;
      return field.focus();
    case "save-status": {
      const entry = proposal.querySelector<HTMLTextAreaElement>("[name=entry]")!.value;
      const next = await post<Snapshot>("status/apply", { token: id, entry });
      accept(next);
      const saved = document.createElement("p");
      saved.className = "answer saved";
      saved.textContent = `Saved · ${entry}`;
      conversation.append(saved);
      resetDraft();
      saved.scrollIntoView({ block: "nearest" });
      return field.focus();
    }
    case "prepare-handoff": return void ask(true);
    case "delegate": return void launch(id);
    case "clear-chat":
      conversation.replaceChildren();
      field.value = "";
      chatRequest?.abort();
      resetDraft();
      return field.focus();
    case "discard-plan":
      chatRequest?.abort();
      resetDraft();
      return field.focus();
    case "new": return show(taskEditor(data, freshTask("", id === "today", id === "backlog")));
    case "task": if (task) return show(taskEditor(data, task)); break;
    case "project": return show(projectEditor(data, projectOf(data, id)));
    case "import": return show(projectEditor(data, undefined, id));
    case "go":
      modal.close();
      location.hash = `projects/${id}`;
      return;
    case "step": {
      const project = route().project;
      const title = data.knowledge.find(c => c.folder === project?.folder)?.next[Number(id)];
      if (title) return show(taskEditor(data, { ...freshTask(title.slice(0, 300), false, true), notes: `Knowledge: ${title}` }));
      break;
    }
    case "card": if (card) return show(cardDetails(data, card)); break;
    case "acknowledge":
      if (!card) break;
      return change({ kind: "card", action: "done", id, changed: card.changed });
    case "followed-up":
      if (!task) break;
      return change({ kind: "followed-up", id, date: task.followUp });
    case "open-session": return void await post("session", { id });
    case "session-link": {
      const link = modal.querySelector<HTMLInputElement>("[name=sessionLink]")!.value;
      await change({ kind: "session-link", id, link });
      return feedback(link ? "Session linked" : "Session link removed");
    }
    case "summary": return void summary({ id, version: modal.querySelector<HTMLElement>("#answer")!.dataset.version });
    case "take":
    case "backlog": {
      const first = card?.parts.find(p => p.source === "PR") ?? card?.parts[0];
      if (!first) break;
      return show(taskEditor(data, freshTask(first.title, action === "take", action === "backlog"), id));
    }
    case "link": {
      const selected = modal.querySelector<HTMLSelectElement>("[name=target]")?.value;
      if (!selected) throw new Error("Select a task first.");
      await change({ kind: "link", id: selected, card: id });
      return feedback("Linked to task");
    }
    case "unlink": {
      const target = modal.querySelector<HTMLInputElement>("[name=id]")!.value;
      await change({ kind: "link", id: target, card: id, remove: true }, false);
      modal.querySelector(`[data-action="unlink"][data-id="${CSS.escape(id)}"]`)?.closest(".inline")?.remove();
      return;
    }
    case "watch":
    case "quiet":
    case "dismiss":
    case "restore":
    case "later": {
      const next = new Date(`${data.today}T00:00:00Z`);
      next.setUTCDate(next.getUTCDate() + 1);
      return change({ kind: "card", id, action, date: next.toISOString().slice(0, 10) });
    }
    case "done":
    case "planned": return change({ kind: "toggle", field: action, id });
    case "up": {
      const order = [...page.querySelectorAll<HTMLButtonElement>(".task [data-action=task]")];
      const before = order[order.findIndex(b => b.dataset.id === id) - 1]?.dataset.id;
      if (before) return change({ kind: "move", id, before });
      break;
    }
    case "delete": return show(sheet("Delete task?", `<p>${h(task?.title ?? "")}</p><small>You can restore this task from My plan → Recently removed for 30 days.</small>${button("remove", "Delete task", id, "outline danger")}${button("task", "Cancel", id, "text")}`));
    case "remove": return change({ kind: "remove", id });
    case "ask": return field.focus();
    case "plan-chat":
      if (target.dataset.task || chatRequest) throw new Error("Finish the current update first.");
      if (!field.value && !proposal.childElementCount) field.value = "Plan my day around my most important next steps.";
      field.focus();
      return field.select();
  }
  throw new Error("This item has changed. Refresh and try again.");
}

async function submit(form: HTMLFormElement) {
  const fields = new FormData(form);
  const get = (name: string) => String(fields.get(name) ?? "");
  if (form.id === "quick") {
    const title = get("title").trim();
    if (!title) throw new Error("Enter a task.");
    await change({ kind: "task", task: freshTask(title, true) });
    const input = page.querySelector<HTMLInputElement>("#quick input")!;
    input.value = "";
    input.focus();
    return;
  }
  switch (form.dataset.form) {
    case "task": {
      const status = get("status");
      const priority = get("priority");
      if (status !== "active" && status !== "waiting" && status !== "backlog" && status !== "done") throw new Error("Invalid status.");
      if (priority !== "high" && priority !== "low" && priority !== "normal") throw new Error("Invalid priority.");
      await change({ kind: "task", card: get("card"), task: {
        id: get("id"), title: get("title"), project: get("project"), notes: get("notes"), priority, status, due: get("due"),
        waitingFor: get("waitingFor"), followUp: get("followUp"), planned: fields.has("planned"),
      } }, true, "Task saved");
      return;
    }
    case "project": {
      const id = get("id");
      await change({ kind: "project", project: { id, title: get("title"), goal: get("goal"), folder: get("folder") } });
      location.hash = `projects/${id || data.projects.at(-1)!.id}`;
      return;
    }
    case "plan":
      return change({ kind: "plan", ids: fields.getAll("chosen").map(String) }, true, "Plan saved");
    case "settings": {
      const next: Settings = {
        autoPlan: fields.has("autoPlan"), dailyReview: fields.has("dailyReview"),
        orgs: get("orgs").split(/[\s,]+/).filter(Boolean), teams: fields.has("teams"), mail: fields.has("mail"),
        calendar: fields.has("calendar"), s360: fields.has("s360"), summaries: fields.has("summaries"),
        hooks: fields.has("hooks"), excerpts: fields.has("excerpts"), sound: fields.has("sound"),
      };
      accept(await post<Snapshot>("settings", next));
      modal.close();
      return feedback("Settings saved");
    }
    case "ask": return void ask();
  }
}

function updateFields() {
  const status = modal.querySelector<HTMLSelectElement>("[name=status]");
  const planned = modal.querySelector<HTMLInputElement>("[name=planned]");
  if (status && planned) {
    modal.querySelector<HTMLElement>("#waiting")!.hidden = status.value !== "waiting";
    if (status.value === "done" || status.value === "backlog") planned.checked = false;
    planned.disabled = status.value === "done";
  }
  const hook = modal.querySelector<HTMLInputElement>("[name=hooks]");
  if (hook) modal.querySelector<HTMLInputElement>("[name=excerpts]")!.disabled = !hook.checked;
  for (const auto of modal.querySelectorAll<HTMLInputElement>("[name=autoPlan], [name=dailyReview]")) {
    auto.disabled = !data.workspace;
    if (auto.disabled) auto.checked = false;
  }
}

async function perform(run: () => Promise<void>) {
  if (pending) return;
  pending = true;
  modal.toggleAttribute("aria-busy", true);
  try {
    const error = modal.querySelector<HTMLElement>("#error");
    if (error) error.hidden = true;
    await run();
    updateFields();
  } catch (error) {
    feedback((error as Error).message, true);
  } finally {
    pending = false;
    modal.removeAttribute("aria-busy");
  }
}

document.addEventListener("click", event => {
  const button = (event.target as Element).closest<HTMLButtonElement>("button[data-action]");
  if (!button || !data) return;
  const { action, id } = button.dataset;
  if (action === "close") modal.close();
  else if (action) void perform(() => click(action, id ?? ""));
});
modal.addEventListener("close", () => assistant?.abort());
field.addEventListener("keydown", event => {
  if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
  event.preventDefault();
  composer.requestSubmit();
});
modal.addEventListener("change", event => {
  const input = event.target;
  if (!(input instanceof HTMLInputElement || input instanceof HTMLSelectElement)) return;
  if (input.name === "planned" && input instanceof HTMLInputElement && input.checked) {
    const status = modal.querySelector<HTMLSelectElement>("[name=status]")!;
    if (status.value === "backlog") status.value = "active";
  }
  if (input.name === "folder") {
    const title = modal.querySelector<HTMLInputElement>("[name=title]")!;
    if (!title.value) title.value = data.knowledge.find(c => c.folder === input.value)?.title || "";
  }
  updateFields();
});
document.addEventListener("submit", event => {
  event.preventDefault();
  if (event.target instanceof HTMLFormElement) {
    const form = event.target;
    void perform(() => submit(form));
  }
});
window.addEventListener("hashchange", () => {
  modal.close();
  if (data) visitPage();
  page.scrollTo(0, 0);
});
window.addEventListener("focus", poll);
void poll();
setInterval(poll, 3000);
setInterval(() => { if (data && !modal.open) render(); }, 60000);
