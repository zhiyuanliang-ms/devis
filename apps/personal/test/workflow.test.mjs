import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import electron from "electron";
import { applyReading, personalRelease, startDesk } from "../../../out/personal/apps/personal/host.mjs";
import { command, defaults, localDay, receive, removedItems, Store } from "../../../out/personal/apps/personal/workflow/desk.mjs";
import { collectTurns, configureHooks } from "../../../out/personal/apps/personal/workflow/sessions.mjs";
import { latestAnswer, replyForSummary, toTurn } from "../../../out/personal/apps/personal/workflow/session-hook.mjs";
import { fromChats, fromMail, triage, workCards } from "../../../out/personal/apps/personal/workflow/sources.mjs";
import { sendToDesktop } from "../../../out/personal/apps/personal/workflow/desktop.mjs";
import { TaskUpdates } from "../../../out/personal/apps/personal/workflow/updates.mjs";
import { attention } from "../../../out/personal/apps/personal/web/view.js";
import { contextFrom, readLibrary } from "../../../out/personal/apps/personal/workflow/context.mjs";
import { Planner } from "../../../out/personal/apps/personal/workflow/planner.mjs";
import { ProgressTracker, projectPulls, recordProgress } from "../../../out/personal/apps/personal/workflow/progress.mjs";
import { taskContext } from "../../../out/personal/apps/personal/workflow/references.mjs";
import { sessionCatalog } from "../../../out/personal/apps/personal/workflow/session-catalog.mjs";

function scratch(t) {
    const root = mkdtempSync(join(tmpdir(), "devis-planner-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    return root;
}

const task = { id: "", title: "Decide rollout", notes: "", priority: "high", status: "backlog", planned: false,
    project: "", due: "", waitingFor: "", followUp: "" };
const request = { id: "pr:demo:1", group: "pr:demo:1", source: "PR", version: "first", level: "action",
    title: "Check scope", detail: "Review", at: Date.now(), url: "" };

const notes = [contextFrom("search", `# Search
## Goal
Improve indexing
## Progress
- Design shared with teammate@example.org at https://example.org/draft
## Next steps
- [x] Already shipped
- [ ] Review the migration
2. Update the client
## Decisions
- Private decision, not an action
`, Date.now())];

test("reported progress updates one linked README only after confirmation and rejects conflicting edits", async t => {
    const root = scratch(t);
    const dir = join(root, "Knowledge", "search");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "README.md");
    const before = "\uFEFF# Index\r\n\r\nLast updated: 2025-01-02\r\n\r\n## Progress\r\n- PR 5432 opened\r\n\r\n## Next steps\r\n- Deploy\r\n";
    writeFileSync(file, before);
    const store = new Store(root);
    store.change(s => {
        s.workspace = root;
        command(s, { kind: "project", project: { id: "", folder: "search", title: "Index", goal: "" } }, ["search"]);
        command(s, { kind: "task", task: { ...task, project: s.projects[0].id, planned: true } }, []);
    });
    const line = "PR 5432 merged into main. Deployment is planned for the next infra rollout.";
    const writer = new TaskUpdates(store, async () => JSON.stringify({ entry: line, path: "other.md" }));
    const draft = () => writer.draft(store.data.tasks[0].id, "Merged; not deployed", new AbortController().signal);
    const { update } = await draft();
    assert.equal(readFileSync(file, "utf8"), before);
    assert.throws(() => writer.apply(update.token, "status\n## Change"), /one plain line/);
    const concurrent = before.replace("PR 5432 opened", "PR 5432 approved");
    writeFileSync(file, concurrent);
    assert.throws(() => writer.apply(update.token, line), /changed/);
    assert.equal(store.data.tasks[0].lastUpdate, undefined);
    const second = await draft();
    writer.apply(second.update.token, line);
    assert.throws(() => writer.apply(second.update.token, line), /changed/);
    assert.equal(readFileSync(file, "utf8"), concurrent.replace("2025-01-02", localDay())
        .replace("- PR 5432 approved", `- PR 5432 approved\r\n- ${localDay()}: ${line}`));
    const saved = new Store(root).data;
    assert.equal(saved.tasks[0].status, "active");
    assert.equal(saved.tasks[0].planned, true);
    assert.equal(saved.tasks[0].lastUpdate.text, line);
    assert.equal(saved.progress.days[0].events[0].project, "search");
    assert.ok(saved.progress.days[0].events[0].text.includes(line));
    assert.equal(existsSync(join(root, "other.md")), false);
});

test("Desktop gets the original assignment once and only after a fresh folder session is verified", async t => {
    const root = scratch(t);
    const request = "Fix search & verify the test; don't publish";
    const calls = [];
    let name;
    let wrong = false;
    const run = async args => {
        calls.push(args);
        if (args[0] === "project") return JSON.stringify([{ id: "folder-id", container_kind: "folder", main_repo_path: root }]);
        if (args[1] === "list") return JSON.stringify(name ? [
            { id: "broker", type: "chat" },
            { id: "child", name, type: "session", project_id: "folder-id", path: wrong ? join(root, "other") : root,
                creator_session_id: "broker", app_url: "ghapp://sessions/child" },
        ] : []);
        if (args[0] === "chat") name = JSON.parse(args.at(-1).match(/\{.+\}/)[0]).name;
        return "";
    };
    const signal = new AbortController().signal;
    const target = await sendToDesktop(root, request, undefined, signal, run);
    assert.equal(target.launcher, "broker");
    assert.equal(target.url, "ghapp://sessions/child");
    assert.ok(!calls.find(args => args[0] === "chat").at(-1).includes(request));
    assert.deepEqual(calls.filter(args => args[1] === "send"), [["session", "send", "--mode", "interactive", "--", "child", request]]);
    calls.length = 0;
    name = undefined;
    wrong = true;
    await assert.rejects(sendToDesktop(root, request, undefined, signal, run), /No assignment was sent/);
    assert.ok(!calls.some(args => args.includes(request)));
});

test("mail and Teams keep work only and do not elevate casual questions, copied requests or shared links", async () => {
    const config = { ...defaults().settings, summaries: true };
    const at = new Date().toISOString();
    const mail = (subject, text, to = "you") => ({ threadId: subject, messageId: subject, subject, fromName: "Alex", to, text, at, mine: false });
    const model = async data => {
        const rows = JSON.parse(data);
        assert.doesNotMatch(data, /lunch|pickup code/i);
        return JSON.stringify({ conversations: rows.map(row => row.chat === "Weekend"
            ? { key: row.key, importance: "low", summary: "SKIP", needsYou: "" }
            : { key: row.key, importance: "high", summary: "Confirm schedule", needsYou: "Approve release" }) });
    };
    const scan = { cursors: { inbox: at }, errors: [], lines: [
        mail("Lunch?", "Can you grab lunch?"), mail("Pickup code 123456", "Please collect"),
        mail("Weekend", "Bring the board games?"), mail("Release", "Can you approve the release?"),
        mail("Deployment", "Please approve", "cc"),
    ] };
    const result = await fromMail(scan, config, undefined, model);
    assert.deepEqual(result.notices.map(n => [n.title, n.level]), [["Release", "action"], ["Deployment", "update"]]);
    assert.equal(result.mail.inbox, at);
    assert.doesNotMatch(JSON.stringify(result), /weekend|games|lunch|123456/i);
    const offline = await fromMail(scan, config, undefined, async () => { throw new Error("Model unavailable"); });
    assert.doesNotMatch(JSON.stringify(offline.notices), /weekend|games|lunch|123456/i);
    assert.ok(offline.problem);
    const ask = { ref: { org: "demo", repo: "api", project: "data", prId: 55 }, chatId: "one",
        messageId: "pr", at, fromName: "Alex", audience: "direct", snippet: "FYI only" };
    const chat = await fromChats({ asks: [ask], lines: [{ chatId: "one", messageId: "two", at, mine: false, text: "Lunch?" }],
        cursors: new Map(), errors: [] }, config, undefined, model);
    assert.deepEqual(chat.notices.map(n => n.level), ["update"]);
    const s = defaults();
    receive(s, [{ ...request, source: "Mail", title: "Grab lunch?", level: "misc" }]);
    assert.deepEqual(workCards(s), []);
    command(s, { kind: "task", task, card: request.group }, []);
    assert.equal(workCards(s).length, 1);
});

test("Done acknowledges only current evidence and follow-ups, not the underlying work", () => {
    const s = { ...defaults(), today: localDay() };
    receive(s, [request]);
    command(s, { kind: "card", action: "done", id: request.group, changed: s.cards[0].changed }, []);
    assert.equal(attention(s).length, 0);
    receive(s, [{ ...request, id: "chat", source: "Teams", at: request.at + 1, level: "update" }]);
    assert.equal(attention(s).length, 0, "an FYI doesn't resurface a handled ask");
    receive(s, [{ ...request, version: "new-review", at: request.at + 2 }]);
    assert.equal(attention(s).length, 1);
    command(s, { kind: "task", task: { ...task, status: "waiting", waitingFor: "Team", followUp: s.today } }, []);
    command(s, { kind: "followed-up", id: s.tasks[0].id, date: s.today }, []);
    assert.equal(s.tasks[0].status, "waiting");
    assert.equal(s.tasks[0].followUp, "");
});

test("plans and edited tasks retain trusted references, not guesses from the model or an obsolete step", async t => {
    const root = scratch(t);
    const folder = join(root, "Knowledge", "routing");
    const repo = join(root, "ServiceRepos", "Routing.Infrastructure", ".git");
    mkdirSync(repo, { recursive: true });
    mkdirSync(join(folder, "docs"), { recursive: true });
    const design = join(folder, "docs", "Routing plan.md");
    writeFileSync(design, "# Routing");
    writeFileSync(join(root, "Knowledge", "outside.md"), "Not a project document");
    writeFileSync(join(repo, "config"), '[remote "origin"]\n url = https://dev.azure.com/demo/Test%20Project/_git/Routing.Infrastructure\n');
    const file = join(folder, "README.md");
    const markdown = `# Routing
Last updated: 2026-01-01
## Goal
See [Design](./docs/Routing%20plan.md#sequence).
## Progress
- Infra 12345 (provision regional zones)
- \`sample/cli\` PR #4321
## Next steps
- Release Infra 12345 to production
- Revisit PR #4321
- [x] Old PR https://github.com/sample/cli/pull/100
- [bad](../outside.md) [bad](%2e%2e/outside.md) [bad](file:///tmp/test.md) [bad](https://user@example.org/doc.md)
`;
    writeFileSync(file, markdown);
    let library = readLibrary(root);
    const [note] = library.knowledge;
    assert.equal(note.asOf, "2026-01-01");
    assert.deepEqual([...library.files.values()], [file, design]);
    assert.doesNotMatch(JSON.stringify(note), /outside\.md|file:\/\/|user@example\.org/);
    const store = new Store(root);
    store.change(s => { s.workspace = root; s.settings.dailyReview = true; s.settings.autoPlan = true; });
    const url = "https://dev.azure.com/demo/Test%20Project/_git/Routing.Infrastructure/pullrequest/12345";
    assert.deepEqual([...projectPulls(store.data, [note]).keys()], [url, "https://github.com/sample/cli/pull/4321"]);
    const merged = { title: "Provision regional zones", status: "Merged", checked: Date.now(), changed: 1, revision: "v1" };
    store.change(s => { s.progress.pulls[url] = merged; });
    let input;
    const planner = new Planner(store, () => library.knowledge, async prompt => {
        input = JSON.parse(prompt);
        return JSON.stringify({ answer: "Ready", plan: [{ ref: "K1", title: "Release to production", url: "https://example.org/guess" }] });
    });
    const preview = await planner.ask("Plan the release", undefined, new AbortController().signal);
    assert.deepEqual(input.data.workspace[0].candidates[0].prs[0].status, "Merged");
    assert.doesNotMatch(JSON.stringify(input), /https:|Routing%20plan|outside\.md/);
    const context = preview.plan.items[0].context;
    assert.equal(context.subject, merged.title);
    assert.equal(context.caveat, "Rollout not verified");
    assert.deepEqual(context.links.map(link => link.url || link.document),
        [url, "note:routing/docs/Routing plan.md", "project:routing"]);
    planner.apply(preview.plan.token);
    store.change(s => command(s, { kind: "task", task: { ...s.tasks[0], title: "Verify rollout", notes: "Manual edit" } }, []));
    writeFileSync(file, markdown.replace("- Release Infra 12345", "- [x] Release Infra 12345"));
    library = readLibrary(root);
    const reopened = new Store(root).data;
    assert.deepEqual(taskContext(reopened, reopened.tasks[0], library.knowledge), context);
    assert.equal(reopened.tasks[0].status, "active", "a checked-off note or merged PR cannot complete the release");
});

test("project checks separate live PRs from activity, keep the last good read and catch up late work", async t => {
    const root = scratch(t);
    const store = new Store(root);
    const at = (day, hour, min) => new Date(2026, 2, day, hour, min).getTime();
    const url = "https://github.com/sample/cli/pull/55";
    const checked = at(8, 17, 55);
    store.change(s => {
        s.workspace = root;
        command(s, { kind: "task", task: { ...task, planned: true, notes: `Private notes ${url}` } }, [], checked);
        receive(s, [{ ...request, title: "Unrelated mail", source: "Mail", at: checked }], checked);
    });
    let lookups = 0;
    let revision = "v1";
    let now = checked;
    const summaries = [];
    const tracker = new ProgressTracker(store, () => [], async link => {
        assert.equal(link, url);
        lookups++;
        if (!revision) throw new Error("Offline");
        return { title: "Change the index", revision, status: "Open", checked: now, changed: at(1, 14, 0) };
    }, async prompt => {
        summaries.push(JSON.parse(prompt));
        return "Index work planned, not deployed.";
    });
    await tracker.check("auto", now);
    assert.equal(lookups, 0);
    store.change(s => { s.settings.dailyReview = true; });
    await tracker.check("auto", now);
    assert.equal(summaries.length, 0);
    assert.equal(store.data.progress.days[0].events.length, 1, "an older PR is context, not today's work");
    now = at(8, 18, 0);
    revision = "v2";
    await Promise.all([tracker.check("auto", now), tracker.check("auto", now)]);
    assert.equal(lookups, 2);
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0].events.length, 2);
    assert.doesNotMatch(JSON.stringify(summaries), /Unrelated mail|Private notes|https:\/\//);
    assert.equal(store.data.progress.pulls[url].changed, now);
    assert.equal(store.data.tasks[0].status, "active");
    const lastGood = store.data.progress.pulls[url];
    now = at(8, 18, 45);
    await tracker.check("auto", now);
    assert.equal(store.data.progress.pulls[url].changed, lastGood.changed);
    const lastChecked = store.data.progress.pulls[url].checked;
    revision = "";
    now = at(8, 19, 25);
    await tracker.check("auto", now);
    assert.match(store.data.progress.problem, /Offline/);
    assert.equal(store.data.progress.pulls[url].checked, lastChecked);
    assert.equal(summaries.length, 1, "polls are not repeated summaries");
    now = at(8, 23, 55);
    store.change(s => {
        command(s, { kind: "toggle", id: s.tasks[0].id, field: "done" }, [], now);
        recordProgress(s, [], now);
    });
    await tracker.check("auto", now);
    assert.equal(summaries.length, 1);
    await tracker.check("auto", at(9, 0, 4));
    assert.equal(summaries.length, 2);
    assert.equal(summaries[1].day, "2026-03-08");
    assert.match(JSON.stringify(summaries[1]), /Completed: Decide rollout/);
    assert.equal(new Store(root).data.progress.days[0].summary, "Index work planned, not deployed.");
    await tracker.check("auto", at(16, 8, 0));
    assert.deepEqual(store.data.progress.days, []);
});

test("in-flight project checks and summaries cannot replace new decisions or cross a disconnect", async t => {
    const store = new Store(scratch(t));
    store.change(s => {
        s.settings.dailyReview = true;
        command(s, { kind: "task", task: { ...task, notes: "https://github.com/sample/cli/pull/42" } }, []);
    });
    const tracker = new ProgressTracker(store, () => [], async () => {
        store.change(s => command(s, { kind: "task", task: { ...s.tasks[0], title: "Decide later" } }, []));
        return { title: "Migration", status: "Draft", checked: Date.now(), changed: 1, revision: "v2" };
    }, async () => {
        store.change(s => {
            command(s, { kind: "toggle", id: s.tasks[0].id, field: "done" }, []);
            recordProgress(s, []);
        });
        return "Outdated";
    });
    await tracker.check("review");
    assert.equal(store.data.tasks[0].title, "Decide later");
    assert.equal(store.data.tasks[0].status, "done");
    assert.equal(store.data.progress.days[0].summary, undefined);
    const other = new ProgressTracker(store, () => [], async () => assert.fail("no open tasks"), async () => {
        other.stop();
        return "Not from the new workspace";
    });
    await other.check("review");
    assert.equal(store.data.progress.days[0].summary, undefined);
});

test("automatic plans use Knowledge once a day and remember edits and deletions across restarts", async t => {
    const root = scratch(t);
    const store = new Store(root);
    let calls = 0;
    const model = async prompt => {
        calls++;
        assert.doesNotMatch(prompt, /Already shipped|Private decision|Private notice|example\.org/);
        const { candidates } = JSON.parse(prompt).workspace[0];
        assert.deepEqual(candidates.map(c => c.source), ["Review the migration", "Update the client"]);
        return JSON.stringify({ answer: "Plan", plan: [{ ref: "K1", title: "Review migration" }, { ref: "K2" }] });
    };
    const planner = new Planner(store, () => notes, model);
    await planner.start();
    assert.equal(calls, 0);
    store.change(s => {
        s.settings.autoPlan = true;
        receive(s, [{ ...request, detail: "Private notice" }]);
    });
    await Promise.all([planner.start(), planner.start()]);
    assert.equal(planner.status.problem, "");
    assert.equal(store.data.projects.length, 1);
    assert.equal(store.data.projects[0].folder, "search");
    assert.ok(store.data.tasks.every(t => t.project === store.data.projects[0].id && t.planned && t.autoPlanned));
    const [first, second] = store.data.tasks;
    store.change(s => {
        command(s, { kind: "task", task: { ...first, title: "My scope" } }, []);
        command(s, { kind: "remove", id: second.id }, []);
    });
    const reopened = new Store(root);
    await new Planner(reopened, () => notes, model).start();
    assert.equal(calls, 1);
    reopened.change(s => {
        s.planDate = "2020-01-01";
        command(s, { kind: "task", task }, []);
    });
    let tomorrow;
    await new Planner(reopened, () => notes, async prompt => {
        tomorrow = JSON.parse(prompt);
        return JSON.stringify({ answer: "Plan", plan: [{ ref: tomorrow.tasks.find(t => t.eligible).ref }] });
    }).start();
    assert.deepEqual(tomorrow.workspace[0].candidates, [], "renamed and deleted source steps do not respawn");
    assert.deepEqual(reopened.data.tasks.filter(t => t.planned).map(t => t.title), ["My scope", task.title]);
    assert.equal(reopened.data.planDate, localDay());
});

test("a late or invalid daily response cannot replace a hand-edited plan or invent work", async t => {
    const store = new Store(scratch(t));
    store.change(s => { s.settings.autoPlan = true; });
    const old = structuredClone(store.data);
    const broken = new Planner(store, () => notes, async () => JSON.stringify({
        answer: "ok", plan: [{ ref: "K1" }, { ref: "new", title: "Invented" }],
    }));
    await broken.start();
    assert.match(broken.status.problem, /Unknown task/);
    assert.deepEqual(store.data, old);
    const late = new Planner(store, () => notes, async () => {
        store.change(s => command(s, { kind: "task", task: { ...task, planned: true } }, []));
        return JSON.stringify({ answer: "ok", plan: [{ ref: "K1" }] });
    });

    await late.start();
    assert.deepEqual(store.data.tasks.map(t => t.title), [task.title]);
    assert.deepEqual(store.data.projects, []);
});

test("launch can enable planning for an existing workspace and rotate only yesterday's automatic picks", async t => {
    const root = scratch(t);
    const workspace = join(root, "workspace");
    const dir = join(workspace, "Knowledge", "demo");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "README.md"), "# Demo\n## Next steps\n- Choose scope\n");
    const before = new Store(root);
    before.change(s => {
        s.workspace = workspace;
        delete s.settings.autoPlan;
        for (const title of ["Manual", "Stay", "Rotate"]) {
            command(s, { kind: "task", task: { ...task, title, planned: true } }, []);
            if (title !== "Manual") s.tasks.at(-1).autoPlanned = true;
        }
        s.planDate = "2020-01-01";
    });
    let calls = 0;
    const desk = await startDesk({ data: root, planWorkspace: workspace, copilotHome: join(root, "home"), version: "test" }, async prompt => {
        calls++;
        const data = JSON.parse(prompt);
        return JSON.stringify({ answer: "Plan", plan: [{ ref: data.tasks.find(t => t.title === "Stay").ref }, { ref: "K1" }] });
    });
    t.after(() => desk.close());
    desk.activate();
    const saved = await (await fetch(`${desk.url}api/desk`)).json();
    assert.equal(calls, 1);
    assert.equal(saved.settings.autoPlan, true);
    assert.deepEqual(saved.removed, [], "daily rotation is not a deletion");
    assert.deepEqual(saved.tasks.filter(t => t.planned).map(t => t.title), ["Manual", "Stay", "Choose scope"]);
    assert.equal(saved.tasks.find(t => t.title === "Rotate").status, "active");
    assert.equal(saved.tasks.find(t => t.title === "Manual").autoPlanned, undefined);
});

test("chat supports a question, preview, follow-up and atomic apply without deleting work", async t => {
    const store = new Store(scratch(t));
    const signal = new AbortController().signal;
    store.change(s => {
        receive(s, [request]);
        command(s, { kind: "task", task: { ...task, planned: true, notes: "Keep me" }, card: request.group }, []);
    });
    const before = structuredClone(store.data);
    const original = before.tasks[0];
    const responses = [
        { answer: "Three options", plan: null },
        { answer: "Proposed", plan: [{ ref: "T1", title: "New title" }, { ref: "K1" }, { ref: "new", title: "Invite the team" }] },
        { answer: "Refined", plan: [{ ref: "T3", priority: "high", due: "2027-01-02" }, { ref: "T1", priority: "low" }] },
    ];
    const planner = new Planner(store, () => notes, async () => JSON.stringify(responses.shift()));
    assert.deepEqual(await planner.ask("What is left?", undefined, signal), { answer: "Three options" });
    const first = await planner.ask("Update titles and add two tasks", undefined, signal);
    assert.deepEqual(first.plan.items.map(i => i.title), ["New title", "Review the migration", "Invite the team"]);
    const second = await planner.ask("Drop the migration, invite first", first.plan.token, signal);
    assert.deepEqual(store.data, before);
    assert.throws(() => planner.apply(first.plan.token), /out of date/);
    store.change(s => receive(s, [{ ...request, version: "updated" }]));
    planner.apply(second.plan.token);
    assert.deepEqual(store.data.tasks.map(t => t.title), ["Invite the team", "New title"]);
    assert.equal(store.data.tasks[0].due, "2027-01-02");
    assert.equal(store.data.tasks[1].id, original.id);
    assert.equal(store.data.tasks[1].notes, original.notes);
    assert.deepEqual(store.data.tasks[1].links, original.links);
    assert.equal(store.data.projects.length, 0, "an abandoned draft leaves no project");
    assert.equal(store.data.cards[0].parts[0].version, "updated");
    assert.throws(() => planner.apply(second.plan.token), /out of date/);
});

test("removing a task from today is not deletion, and stale chat drafts cannot overwrite edits", async t => {
    const store = new Store(scratch(t));
    store.change(s => command(s, { kind: "task", task: { ...task, planned: true } }, []));
    const planner = new Planner(store, () => notes, async () => JSON.stringify({ answer: "Cleared", plan: [] }));
    const propose = () => planner.ask("Clear today", undefined, new AbortController().signal);
    const first = await propose();
    store.change(s => command(s, { kind: "task", task: { ...s.tasks[0], title: "Changed" } }, []));
    assert.throws(() => planner.apply(first.plan.token), /out of date/);
    const second = await propose();
    assert.deepEqual(second.plan.removed, ["Changed"]);
    planner.apply(second.plan.token);
    assert.deepEqual(store.data.tasks.map(t => [t.title, t.planned, t.status]), [["Changed", false, "active"]]);
});

test("deleted work survives restart with its original identity, notes, provenance and links", async t => {
    const root = scratch(t);
    const store = new Store(root);
    store.change(s => {
        command(s, { kind: "project", project: { id: "", title: "Index", folder: "", goal: "" } }, []);
        receive(s, [request]);
        command(s, { kind: "task", task: { ...task, project: s.projects[0].id, planned: true, status: "waiting",
            due: "2027-02-01", waitingFor: "Approval", followUp: "2027-01-23", notes: "Keep the notes" }, card: request.group }, []);
        Object.assign(s.tasks[0], { knowledgeKey: "step", lastUpdate: { at: 5, text: "Reviewed" },
            origin: { subject: "Index", links: [{ label: "Design", document: "note:index/design.md" }] } });
    });
    const old = store.data.tasks[0];
    store.change(s => command(s, { kind: "remove", id: old.id }, []));
    const reopened = new Store(root);
    assert.deepEqual(reopened.data.dismissedSteps, ["step"]);
    const [item] = removedItems(reopened.data);
    assert.doesNotMatch(JSON.stringify(item), /Keep the notes|design.md/);
    const planner = new Planner(reopened, () => [], async () => assert.fail("Recovery must not require Copilot"));
    const reply = await planner.ask("帮我把误删的plan加回来", undefined, new AbortController().signal);
    assert.ok(reply.recover);
    assert.deepEqual(reopened.data.tasks, [], "chat waits for confirmation");
    reopened.change(s => receive(s, [], Date.now() + 15 * 86_400_000));
    assert.equal(reopened.data.cards.length, 1);
    const recover = () => reopened.change(s => command(s, { kind: "recover", id: item.id }, []));
    recover();
    const restored = new Store(root).data;
    assert.deepEqual(restored.tasks, [{ ...old, changed: restored.tasks[0].changed }]);
    assert.deepEqual(restored.dismissedSteps, []);
    assert.deepEqual(removedItems(restored), []);
    assert.throws(recover, /expired or was already restored/);
});

test("undoing a cleared plan restores the group without losing newer edits or picks", async t => {
    const store = new Store(scratch(t));
    const add = (s, title) => command(s, { kind: "task", task: { ...task, title, planned: true } }, []);
    store.change(s => { add(s, "One"); add(s, "Two"); });
    const planner = new Planner(store, () => [], async () => JSON.stringify({ answer: "Clear", plan: [] }));
    const draft = await planner.ask("Clear today", undefined, new AbortController().signal);
    assert.deepEqual(store.data.removals, [], "a preview is not an applied change");
    planner.apply(draft.plan.token);
    const [one, two] = removedItems(store.data);
    assert.equal(one.batch, two.batch);
    store.change(s => {
        command(s, { kind: "task", task: { ...s.tasks[1], title: "Revised" } }, []);
        add(s, "New");
    });
    store.change(s => command(s, { kind: "recover", id: one.batch }, []));
    assert.deepEqual(store.data.tasks.filter(t => t.planned).map(t => t.title), ["One", "Revised", "New"]);
    store.change(s => command(s, { kind: "plan", ids: [] }, []));
    const [first] = removedItems(store.data);
    store.change(s => command(s, { kind: "recover", id: first.id }, []));
    assert.deepEqual(store.data.tasks.filter(t => t.planned).map(t => t.title), ["One"]);
    assert.throws(() => store.change(s => command(s, { kind: "recover", id: first.batch }, [], first.at + 30 * 86_400_000)), /expired/);
    assert.equal(store.data.removals.length, 2);
});

test("restore distinguishes same-title tasks without stealing a reassigned activity", t => {
    const store = new Store(scratch(t));
    store.change(s => {
        receive(s, [request]);
        command(s, { kind: "task", task, card: request.id }, []);
    });
    const original = store.data.tasks[0];
    store.change(s => command(s, { kind: "remove", id: original.id }, []));
    const id = removedItems(store.data)[0].id;
    store.change(s => command(s, { kind: "task", task, card: request.id }, []));
    const recover = () => store.change(s => command(s, { kind: "recover", id }, []));
    assert.throws(recover, /Unlink/);
    const newer = store.data.tasks[0].id;
    store.change(s => command(s, { kind: "link", id: newer, card: request.id, remove: true }, []));
    recover();
    assert.deepEqual(store.data.tasks.map(t => [t.id, t.status, t.planned, t.links]),
        [[original.id, "backlog", false, [request.id]], [newer, "backlog", false, []]]);
});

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

test("old focus preferences no longer mute alerts; snooze and per-card mute still work", t => {
    assert.equal(triage("Urgent: pickup code 123456, please collect", false), "misc");
    assert.equal(triage("Can you review today?", false), "action");
    assert.equal(triage("Can you review ASAP?", false), "urgent");
    assert.equal(triage("Can you review ASAP?", true), "update");
    const root = scratch(t);
    new Store(root).change(state => { state.focus = true; });
    const s = new Store(root).data;
    const turn = { ...request, source: "Copilot", session: "ready", level: "update" };
    assert.equal(receive(s, [turn]).length, 1);
    command(s, { kind: "card", id: turn.id, action: "later", date: "2099-04-01" }, []);
    assert.deepEqual(receive(s, [{ ...turn, version: "2" }]), []);
    command(s, { kind: "card", id: turn.id, action: "restore" }, []);
    assert.equal(receive(s, [{ ...turn, version: "3" }]).length, 1);
    receive(s, [{ ...turn, version: "late", at: turn.at - 1 }]);
    assert.equal(s.cards[0].parts[0].version, "3");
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
    writeFileSync(join(dir, "workspace.yaml"), 'id: demo\nname: "Review migrations"\nclient_name: vscode-agent-host\n');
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
    assert.equal(notice.title, "Review migrations");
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

test("activity resolves app identities, preserves real hook status and rechecks links at click time", async t => {
    const root = scratch(t);
    const home = join(root, "home");
    const workspace = join(root, "Work #1");
    const folder = join(root, "Code", "User", "globalStorage");
    const meta = join(home, "session-state", "desktop-sdk");
    mkdirSync(meta, { recursive: true });
    mkdirSync(folder, { recursive: true });
    mkdirSync(join(workspace, "Knowledge"), { recursive: true });
    writeFileSync(join(meta, "workspace.yaml"), `id: desktop-sdk\ncwd: ${JSON.stringify(workspace)}\n`);
    const app = new DatabaseSync(join(home, "data.db"));
    app.exec(`CREATE TABLE sessions(id, title, session_type, execution_location, archived_at, updated_at);
        CREATE TABLE workspaces(id, name, session_id, archived_at);
        INSERT INTO workspaces VALUES ('desktop-app','Refresh search','desktop-sdk',NULL);`);
    app.prepare("INSERT INTO sessions VALUES (?,?, 'project','local',NULL,?)").run("desktop-sdk", "Older title", new Date().toISOString());
    app.close();
    const code = new DatabaseSync(join(folder, "agent-host.db"));
    code.exec(`CREATE TABLE sessions_v2(session_uri, provider, verified, is_chat_backing, modified_time, payload);
        CREATE TABLE chats_v2(chat_uri, owner_session_uri, tombstoned, archived, provider_data);
        CREATE TABLE session_chat_catalogs(session_uri, default_chat_uri);
        INSERT INTO session_chat_catalogs VALUES ('copilotcli:/editor-session','chat:default');
        INSERT INTO chats_v2 VALUES ('chat:default','copilotcli:/editor-session',0,0,'{"sdkSessionId":"editor-sdk"}');
        INSERT INTO chats_v2 VALUES ('chat:other','copilotcli:/editor-session',0,0,'{"sdkSessionId":"other-sdk"}');`);
    code.prepare("INSERT INTO sessions_v2 VALUES ('copilotcli:/editor-session','copilotcli',1,0,?,?)").run(Date.now(),
        JSON.stringify({ data: { summary: "Index design", workingDirectories: [pathToFileURL(workspace).href] } }));
    code.close();
    const store = new Store(root);
    configureHooks(home, root, store.data.settings, { ...store.data.settings, hooks: true });
    store.change(s => {
        s.workspace = workspace;
        s.settings.hooks = true;
        receive(s, [{ ...request, id: "session:editor-sdk", group: "session:editor-sdk", source: "Copilot",
            session: "ready", detail: "New reply", level: "update", title: "Work · editor-s" }]);
    });
    const opened = [];
    const desk = await startDesk({ data: root, version: "test", appData: root, copilotHome: home, openSession: async href => opened.push(href) });
    t.after(() => desk.close());
    const snapshot = await (await fetch(`${desk.url}api/desk`)).json();
    assert.deepEqual(snapshot.cards.map(c => [c.parts[0].title, c.parts[0].client, c.parts[0].session]), [
        ["Index design", "VS Code", "ready"], ["Refresh search", "Copilot Desktop", "recent"],
    ]);
    const open = id => fetch(`${desk.url}api/session`, { method: "POST",
        headers: { origin: new URL(desk.url).origin, "content-type": "application/json" },
        body: JSON.stringify({ id: `session:${id}`, href: "vscode://not-a-session" }) });
    assert.equal((await open("desktop-sdk")).status, 200);
    assert.equal((await open("editor-sdk")).status, 200);
    assert.equal(opened[0], "ghapp://sessions/desktop-app");
    const target = new URL(opened[1]);
    assert.equal(target.protocol, "vscode:");
    assert.equal(target.pathname, pathToFileURL(workspace).pathname);
    assert.equal(target.searchParams.get("session"), "agent-host-copilotcli:/editor-session");
    code.open();
    code.exec("UPDATE chats_v2 SET tombstoned = 1");
    code.close();
    assert.equal((await open("editor-sdk")).status, 400);
    assert.equal(opened.length, 2, "a deleted or non-default chat cannot be opened");
    assert.equal(sessionCatalog(home, root, join(root, "another"), [], Date.now()).sessions.size, 0);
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

test("Electron: aligned updates, plan, promote a request, backlog, narrow layout and reload", t => {
    const env = { ...process.env, DEVIS_UI_TEST: scratch(t) };
    delete env.ELECTRON_RUN_AS_NODE;
    const output = execFileSync(electron, [fileURLToPath(new URL("./ui.mjs", import.meta.url))],
        { encoding: "utf8", env, timeout: 60_000, windowsHide: true });
    assert.match(output, /Personal Electron workflow passed/);
});
