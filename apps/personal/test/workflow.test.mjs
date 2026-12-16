import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import electron from "electron";
import { applyReading, personalRelease, startDesk } from "../../../out/personal/apps/personal/host.mjs";
import { command, defaults, receive, Store } from "../../../out/personal/apps/personal/workflow/desk.mjs";
import { collectTurns, configureHooks } from "../../../out/personal/apps/personal/workflow/sessions.mjs";
import { latestAnswer, replyForSummary, toTurn } from "../../../out/personal/apps/personal/workflow/session-hook.mjs";
import { fromChats, fromMail, triage } from "../../../out/personal/apps/personal/workflow/sources.mjs";
import { readLibrary } from "../../../out/personal/apps/personal/workflow/context.mjs";

function scratch(t) {
    const root = mkdtempSync(join(tmpdir(), "devis-planner-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    return root;
}

const task = { id: "", title: "Decide rollout", notes: "", priority: "high", status: "backlog", planned: false,
    project: "", due: "", waitingFor: "", followUp: "" };
const request = { id: "pr:demo:1", group: "pr:demo:1", source: "PR", version: "first", level: "action",
    title: "Check scope", detail: "Review", at: Date.now(), url: "" };

test("one request across multiple sources, explicit planning, and no automatic completion", t => {
    const root = scratch(t);
    const store = new Store(root);
    store.change(s => {
        receive(s, [request, { ...request, source: "Teams", id: "ask" }, { ...request, source: "Mail", id: "message" }]);
        assert.equal(s.cards.length, 1);
        assert.equal(s.cards[0].parts.length, 3);
        assert.deepEqual(s.tasks, []);
        command(s, { kind: "task", task, card: request.group }, []);
        receive(s, [request]);
        assert.equal(s.cards[0].dismissed, true, "polls do not reopen the same review");
        assert.throws(() => command(s, { kind: "task", task, card: request.group }, []), /Already linked/);
        command(s, { kind: "plan", ids: [s.tasks[0].id] }, [], new Date(2026, 2, 8, 23, 59).getTime());
        receive(s, [{ ...request, version: "merged", resolved: true, level: "update", at: request.at + 500 }]);
        assert.equal(s.cards[0].dismissed, false);
    });
    const { data } = new Store(root);
    assert.equal(data.planDate, "2026-03-08");
    assert.equal(data.tasks[0].planned, true);
    assert.equal(data.tasks[0].status, "active");
    assert.throws(() => store.change(s => command(s, { kind: "task", task: { ...task, due: "2026-02-31" } }, [])), /valid date/);
    assert.deepEqual(new Store(root).data, data, "invalid edits don't replace the saved plan");
});

test("urgent versus miscellaneous, snooze, focus and out-of-order session events", () => {
    assert.equal(triage("Urgent: pickup code 123456, please collect", false), "misc");
    assert.equal(triage("Can you review today?", false), "action");
    assert.equal(triage("Can you review ASAP?", false), "urgent");
    assert.equal(triage("Can you review ASAP?", true), "update");
    const s = defaults();
    const turn = { ...request, source: "Copilot", session: "ready", level: "update" };
    assert.equal(receive(s, [turn]).length, 1);
    command(s, { kind: "card", id: turn.id, action: "later", date: "2099-04-01" }, []);
    assert.deepEqual(receive(s, [{ ...turn, version: "2" }]), []);
    command(s, { kind: "card", id: turn.id, action: "restore" }, []);
    command(s, { kind: "focus" }, []);
    assert.deepEqual(receive(s, [{ ...turn, version: "3" }]), []);
    receive(s, [{ ...turn, version: "late", at: turn.at - 1 }]);
    assert.equal(s.cards[0].parts[0].version, "3");
    command(s, { kind: "focus" }, []);
    command(s, { kind: "card", id: turn.id, action: "quiet" }, []);
    assert.deepEqual(receive(s, [{ ...turn, version: "4" }]), []);
});

test("a review arriving by chat and mail uses the same PR key; a paused scan never calls Copilot", async () => {
    const state = defaults();
    state.settings.orgs = ["demo"];
    const at = new Date().toISOString();
    const chat = await fromChats({
        asks: [{ ref: { org: "demo", project: "Test Project", repo: "lib", prId: 1 }, messageId: "msg", chatId: "chat",
            audience: "direct", fromName: "Alex", at, link: "https://teams.microsoft.com/l/message/abc" }],
        lines: [{ chatId: "chat", messageId: "msg", text: "Please review", at }], cursors: new Map(), errors: [],
    }, state.settings);
    assert.equal(chat.notices.length, 1);
    const url = "https://dev.azure.com/demo/Test%20Project/_git/lib/pullrequest/1";
    assert.equal(chat.notices[0].prUrl, url);
    const mail = { lines: [{ threadId: "a", messageId: "b", text: `Can you review ${url}`, at, subject: "Review",
        to: "you", mine: false, fromName: "Alex", link: "https://outlook.office.com/mail/" }], errors: [] };
    const email = await fromMail(mail, state.settings);
    receive(state, [...chat.notices, ...email.notices, request]);
    assert.equal(state.cards.length, 1);
    assert.equal(state.cards[0].parts.length, 3);
    await assert.rejects(fromMail(mail, { ...state.settings, summaries: true }, AbortSignal.abort()), { name: "AbortError" });
});

test("failed reads retain the last good schedule, cursor and follow-up", () => {
    const s = defaults();
    const agenda = [{ id: "event-1", subject: "Review" }];
    applyReading(s, "Calendar", { agenda, notices: [] }, 100);
    applyReading(s, "Teams", { notices: [request], teams: new Map([["chat", "10:00"]]) }, 110);
    command(s, { kind: "task", task: { ...task, status: "waiting", waitingFor: "Feedback", followUp: "2026-12-17" } }, []);
    applyReading(s, "Calendar", { notices: [], problem: "Unavailable" }, 200);
    applyReading(s, "Teams", { notices: [], problem: "Unavailable" }, 210);
    assert.deepEqual(s.agenda, agenda);
    assert.equal(s.health.Calendar.lastSuccess, 100);
    assert.equal(s.cursors.teams.chat, "10:00");
    assert.equal(s.tasks[0].followUp, "2026-12-17");
    assert.equal(s.cards.length, 1);
});

test("the opt-in hook captures only the latest local turn, never prompts or a nested agent", t => {
    const root = scratch(t);
    const home = join(root, "home");
    const data = join(root, "app");
    const store = new Store(data);
    const enabled = { ...store.data.settings, hooks: true, excerpts: true };
    configureHooks(home, data, store.data.settings, enabled);
    store.change(s => { s.settings = enabled; });
    const path = join(home, "hooks", "devis-personal.json");
    const config = JSON.parse(readFileSync(path));
    const invoke = (name, body) => {
        const handler = config.hooks[name][0];
        const result = execFileSync(handler.exec, handler.args, { input: JSON.stringify(body), encoding: "utf8" });
        assert.deepEqual(JSON.parse(result), {});
    };
    const body = { cwd: root, sessionId: "demo", timestamp: Date.now(), prompt: "Not saved" };
    assert.equal(toTurn("agentStop", { ...body, agentId: "nested" }, data, home, true), null);
    assert.equal(toTurn("agentStop", { ...body, cwd: join(data, "sdk") }, data, home, true), null);
    invoke("userPromptSubmitted", body);
    invoke("notification", { ...body, timestamp: body.timestamp + 1, notification_type: "permission_prompt" });
    assert.equal(collectTurns(store, data)[0].session, "input");
    const dir = join(home, "session-state", "demo");
    mkdirSync(dir, { recursive: true });
    const transcriptPath = join(dir, "events.jsonl");
    const events = [
        { type: "assistant.message", data: { content: "Old answer" } },
        { type: "user.message", data: { content: body.prompt } },
    ];
    const lines = () => events.map(e => JSON.stringify(e)).join("\n");
    assert.equal(latestAnswer(lines()), "");
    events.push({ type: "assistant.message", data: { content: "New answer" } },
        { type: "assistant.message", agentId: "child", data: { content: "Not saved" } });
    writeFileSync(transcriptPath, lines());
    invoke("agentStop", { ...body, timestamp: body.timestamp + 2, transcriptPath });
    const [notice] = collectTurns(store, data);
    assert.equal(notice.session, "ready");
    assert.equal(notice.detail, "New answer");
    assert.equal(replyForSummary(home, "demo", notice.version), "New answer");
    events.push({ type: "assistant.message", data: { content: "Later answer" } });
    writeFileSync(transcriptPath, lines());
    assert.equal(replyForSummary(home, "demo", notice.version), "", "a changed answer needs a new user request");
    command(store.data, { kind: "session-link", id: notice.id, link: "ghapp://sessions/desktop-id" }, []);
    assert.equal(store.data.cards[0].sessionLink, "ghapp://sessions/desktop-id");
    assert.deepEqual(collectTurns(store, data), []);
    assert.doesNotMatch(readFileSync(store.path, "utf8"), /Not saved|Old answer/);
    assert.equal(toTurn("agentStop", { ...body, transcriptPath }, data, home, false).excerpt, "");
    configureHooks(home, data, enabled, defaults().settings);
    assert.equal(existsSync(path), false);
    writeFileSync(path, "user content");
    assert.throws(() => configureHooks(home, data, defaults().settings, enabled), /Not replacing/);
    assert.equal(readFileSync(path, "utf8"), "user content");
});

test("local notes are read-only and the personal server has no original development routes", async t => {
    const root = scratch(t);
    const workspace = join(root, "workspace");
    const folder = join(workspace, "Knowledge", "test");
    mkdirSync(folder, { recursive: true });
    const content = "# Sample\n## Goal\nBring it together\n## Next steps\n- Review `sample_data`\n";
    const file = join(folder, "README.md");
    writeFileSync(file, content);
    assert.deepEqual(readLibrary(workspace).knowledge[0].next, ["Review sample_data"]);
    const opened = [];
    const server = await startDesk({ data: root, version: "test", copilotHome: join(root, "home"), chooseWorkspace: async () => workspace,
        notify() {}, openDocument: async path => { opened.push(path); } });
    t.after(() => server.close());
    const post = (path, body) => fetch(`${server.url}api/${path}`, {
        method: "POST", headers: { origin: new URL(server.url).origin, "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const state = await (await post("workspace", {})).json();
    assert.equal(state.knowledge[0].title, "Sample");
    assert.equal(state.cursors, undefined);
    assert.equal((await post("document", { id: "project:test" })).status, 200);
    assert.deepEqual(opened, [file]);
    assert.equal((await post("document", { id: "unknown" })).status, 400);
    assert.equal((await post("jarvis/today", {})).status, 404);
    assert.equal((await post("pipelines", {})).status, 404);
    assert.equal(readFileSync(file, "utf8"), content);
});

test("personal updates exclude regular Devis builds and require a matching Windows installer", () => {
    const release = { tag_name: "personal-v1.2.3-personal.12", assets: [{ name: "Devis-Personal-Setup-1.2.3-personal.12.exe" }] };
    const other = [{ tag_name: "v1.2.4", assets: [{ name: "Devis-Setup-1.2.4.exe" }] },
        { ...release, assets: [] }, { ...release, draft: true }];
    assert.equal(personalRelease(other), null);
    assert.equal(personalRelease([...other, release]).url, "https://github.com/zhiyuanliang-ms/devis/releases/tag/personal-v1.2.3-personal.12");
});

test("Electron: plan, focus, promote a request, backlog, narrow layout and reload", t => {
    const env = { ...process.env, DEVIS_UI_TEST: scratch(t) };
    delete env.ELECTRON_RUN_AS_NODE;
    const output = execFileSync(electron, [fileURLToPath(new URL("./ui.mjs", import.meta.url))],
        { encoding: "utf8", env, timeout: 60_000, windowsHide: true });
    assert.match(output, /Personal Electron workflow passed/);
});
