// Hidden Electron smoke test. Both the planner and the Copilot home are disposable.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app, BrowserWindow, nativeTheme } from "electron";
import { startDesk } from "../../../out/personal/apps/personal/host.mjs";
import { command, receive, Store } from "../../../out/personal/apps/personal/workflow/desk.mjs";

const root = process.env.DEVIS_UI_TEST;
if (!root) throw new Error("Run npm run check:personal.");
app.setPath("userData", root);
app.disableHardwareAcceleration();
process.env.ADO_PR_OPS_AGENCY_PATH = join(root, "no-agency");
const now = Date.now();
const data = join(root, "desk");
const store = new Store(data);
const task = (title, notes, changes = {}) => ({
    id: "", title, notes, project: "", status: "active", priority: "normal",
    due: "", planned: true, waitingFor: "", followUp: "", ...changes,
});
const notice = (id, source, title, detail, level, ago, session) => ({
    id, group: id, source, title, detail, level, url: "", version: "v1", at: now - ago * 60000, session,
});
store.change(state => {
    command(state, { kind: "project", project: { id: "", title: "Search refresh", goal: "Make updates visible sooner.", folder: "" } }, []);
    const project = state.projects[0].id;
    for (const item of [
        task("Review the index migration", "Check the rollout sequence", { project, priority: "high" }),
        task("Agree on a preview date", "Compare the two release windows", { due: "2027-01-01" }),
        task("Publish the client package", "Check release notes and version"),
        task("Confirm the staging window", "", { planned: false, status: "waiting", waitingFor: "Platform team", project }),
        task("Explore the new search layout", "", { planned: false, status: "backlog" }),
    ]) command(state, { kind: "task", task: item }, []);
    state.tasks[2].autoPlanned = true;
    state.settings.calendar = true;
    state.health.Calendar = { at: now, problem: "" };
    state.agenda = ["Design review", "Project sync", "Focus time"].map((subject, i) => ({
        id: String(i), subject, start: new Date(now + (i * 70 + 10) * 60000).toISOString(),
        end: new Date(now + (i * 70 + 40) * 60000).toISOString(), allDay: false, url: "",
    }));
    for (const item of [
        notice("review", "PR", "Retry failed uploads", "Review requested", "action", 8),
        notice("chat", "Teams", "API design review", "Confirm the migration window", "action", 23),
        notice("meeting", "Meeting", "Review the plan", "Follow up on requirements", "action", 32),
        notice("follow", "Meeting", "Send the slides", "Project review", "action", 45),
        notice("session:one", "Copilot", "Research indexing options", "Two approaches compared. One trade-off to review.", "update", 10, "ready"),
        notice("session:two", "Copilot", "Investigate slow requests", "Reading the request logs", "update", 14, "working"),
        notice("mail", "Mail", "Pickup reminder", "Low priority", "misc", 90),
    ]) receive(state, [item], item.at);
});

let desk;
let browser;
async function testUI() {
    // A light OS preference must not switch the planner or its native form controls to light.
    nativeTheme.themeSource = "light";
    const workspace = join(root, "workspace");
    const project = join(workspace, "Knowledge", "search");
    mkdirSync(project, { recursive: true });
    const design = join(project, "design.md");
    writeFileSync(design, "# Design");
    writeFileSync(join(project, "README.md"), "# Search refresh\nLast updated: 2026-01-01\n## Goal\n[Design](design.md)\n## Next steps\n- Review the index migration (demo/index#42)\n");
    const opened = [];
    const delegated = [];
    const start = folder => startDesk({ data: folder, version: "test", copilotHome: join(root, "home"), chooseWorkspace: async () => workspace,
        delegate: async (path, text) => {
            delegated.push([path, text]);
            return { title: "Fix search", url: "ghapp://sessions/new-work" };
        },
        openDocument: async file => opened.push(file), notify: () => assert.fail("Unexpected live notification") }, async prompt => {
        const input = JSON.parse(prompt);
        if (input.events) return "Review still pending.";
        if (input.report) return JSON.stringify({ entry: "Index PR 42 merged into main. The next rollout is planned." });
        if (input.request === "Fix search") return JSON.stringify({ handoff: true, answer: "Not executed", plan: null });
        if (!input.request) return JSON.stringify({ answer: "Plan", plan: [{ ref: input.workspace[0].candidates[0].ref }] });
        return JSON.stringify({
            answer: "Start with the preview date, then review the index migration.",
            plan: [{ ref: "new", title: "Agree on the preview date", priority: "high" }, { ref: input.data.tasks[0].ref }],
        });
    }, async () => ({ title: "Replace the search index", revision: "v1", status: "Draft", checked: Date.now(), changed: Date.now() }));
    desk = await start(data);
    browser = new BrowserWindow({ width: 1180, height: 870, useContentSize: true, show: false,
        titleBarStyle: "hidden", titleBarOverlay: { height: 35 },
        webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false,
            offscreen: !!process.env.DEVIS_PERSONAL_CAPTURE } });
    const run = script => browser.webContents.executeJavaScript(script);
    const until = async expression => {
        for (let i = 0; i < 100; i++) {
            if (await run(`!!(${expression})`)) return;
            await new Promise(r => setTimeout(r, 40));
        }
        throw new Error(`Timed out: ${expression}. ${await run("document.body.innerText.slice(-500)")}`);
    };
    const click = selector => run(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const checkUpdates = async () => {
        const positions = await run(`Array.from(document.querySelectorAll('.task [data-action=status]'), b => b.getBoundingClientRect().left)`);
        assert.ok(positions.length > 1 && Math.max(...positions) - Math.min(...positions) < 1, `Update column: ${positions}`);
    };
    const screenshot = async name => {
        if (!process.env.DEVIS_PERSONAL_CAPTURE) return;
        mkdirSync(process.env.DEVIS_PERSONAL_CAPTURE, { recursive: true });
        await run("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
        const image = await browser.webContents.capturePage(undefined, { stayHidden: true });
        assert.ok(!image.isEmpty());
        writeFileSync(join(process.env.DEVIS_PERSONAL_CAPTURE, `${name}.png`), image.toPNG());
    };
    await browser.loadURL(desk.url);
    await until("document.querySelectorAll('.task').length === 3");
    assert.equal(await run("getComputedStyle(document.querySelector('#quick input')).colorScheme"), "dark");
    assert.doesNotMatch(await run("document.body.innerText"), /Pickup reminder|Pipelines|Workers|Daily Recap|Schedule|Project sync|\bFocus\b/i);
    await checkUpdates();
    await screenshot("today");
    await click("[data-action=ask]");
    await until("document.activeElement === document.querySelector('#ask [name=question]')");
    assert.equal(await run("getComputedStyle(document.querySelector('#ask textarea')).colorScheme"), "dark");
    assert.equal(await run("document.querySelectorAll('.needs .row').length"), 3);
    await click(".needs [data-id=chat][data-action=acknowledge]");
    await until("!document.querySelector('.needs [data-id=chat]') && document.querySelector('.needs [data-id=follow]')");
    await run("document.querySelector('#ask textarea').value='Keep this draft'");
    await click("[data-action=plan]");
    await until("document.querySelector('dialog[open] input[name=chosen]')");
    await screenshot("plan");
    await run("document.querySelector('input[name=chosen]').click(); document.querySelector('dialog form').requestSubmit()");
    await until("!document.querySelector('dialog[open]') && document.querySelectorAll('.task').length === 2");
    await run("document.querySelector('#quick input').value='Read <example> code'; document.querySelector('#quick').requestSubmit()");
    await until("document.querySelector('#page').innerText.includes('Read <example> code')");
    assert.equal(await run("document.querySelectorAll('example').length"), 0);
    await click("a[href='#inbox']");
    await until("document.querySelector('a[href=\"#inbox/misc\"]')");
    assert.equal(await run("document.querySelector('#ask textarea').value"), "Keep this draft");
    assert.equal(await run("!!document.querySelector('#page [data-id=chat]')"), false);
    await click("[data-id=review]");
    await until("document.querySelector('[data-action=take]')");
    await screenshot("inbox");
    await click("[data-action=take]");
    await until("document.querySelector('form[data-form=task]')");
    await run("document.querySelector('dialog form').requestSubmit()");
    await until("!document.querySelector('dialog[open]') && !document.querySelector('#page').innerText.includes('Retry failed uploads')");
    await click("a[href='#inbox/misc']");
    await until("document.querySelector('a.selected[href=\"#inbox/misc\"]')");
    assert.doesNotMatch(await run("document.querySelector('#page').innerText"), /Pickup reminder/);
    await click("a[href='#projects']");
    await until("document.querySelector('.project-nav')");
    await click("a[href='#projects/all/backlog']");
    await until("document.querySelector('#page').innerText.includes('Explore the new search layout')");
    await click(".project-nav a:nth-of-type(3)");
    await until("document.querySelector('.project-intro')");
    await checkUpdates();
    await screenshot("projects");
    await click("a[href='#today']");
    await until("document.querySelectorAll('.task').length === 4");
    browser.setContentSize(740, 520);
    await until("innerWidth <= 750");
    await checkUpdates();
    await screenshot("narrow");
    assert.equal(await run(`['html', '#page', '.tabbar', '#assistant'].every(selector => {
        const el = document.querySelector(selector);
        return el.scrollWidth <= el.clientWidth;
    })`), true, "the planner and tab bar fit at the minimum window size");
    assert.equal(await run(`document.querySelector('#ask textarea').getBoundingClientRect().bottom < innerHeight`), true);
    assert.equal(await run(`(() => {
        const area = navigator.windowControlsOverlay?.getTitlebarAreaRect();
        const ask = document.querySelector('.ask').getBoundingClientRect();
        return ask.left > document.querySelector('.brand').getBoundingClientRect().right &&
            (!area?.width || ask.right <= area.right);
    })()`), true, "Ask Devis stays clear of the brand and native caption buttons");
    await click("[data-action=settings]");
    await until("document.querySelector('dialog[open] [name=hooks]')");
    assert.equal(await run("document.querySelector('[name=excerpts]').disabled"), true);
    await screenshot("settings");
    await click("[data-action=close]");
    await browser.loadURL(desk.url);
    await until("document.querySelectorAll('.task').length === 4");
    await desk.close();
    desk = await start(join(root, "fresh"));
    browser.setContentSize(1210, 840);
    await browser.loadURL(desk.url);
    await until("document.querySelector('#quick') && document.body.innerText.includes('Connect sources')");
    await screenshot("first-run");
    await click("#tools [data-action=library]");
    await until("document.querySelector('dialog[open] [data-action=choose]')");
    await click("dialog [data-action=choose]");
    await until("document.querySelector('dialog [data-action=import]')");
    await click("[data-action=close]");
    await click("#tools [data-action=settings]");
    await run("document.querySelector('input[name=autoPlan]').click(); document.querySelector('input[name=dailyReview]').click(); document.querySelector('dialog form').requestSubmit()");
    await until("document.querySelector('.auto-pick') && document.querySelector('.task').innerText.includes('Review the index migration')");
    assert.match(await run("document.querySelector('.task').innerText"), /Replace the search index/);
    assert.equal(await run("document.querySelector('.task .refs a').href"), "https://github.com/demo/index/pull/42");
    assert.equal(await run("document.querySelector('.task .pr-status').textContent"), "Draft");
    await click(".task .refs [data-action=document]");
    await until("!document.querySelector('dialog[aria-busy]')");
    assert.deepEqual(opened, [design]);
    await click("[data-action=history]");
    await until("document.querySelector('dialog[open] .activity a')");
    await click("[data-action=close]");
    await screenshot("context");
    await click("[data-action=plan-chat]");
    await run(`const question = document.querySelector('[name=question]');
        question.value = 'Put agreeing on the preview date first';
        question.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));`);
    await until("document.querySelector('#proposal [data-action=apply-plan]')");
    assert.equal(await run("document.querySelector('#proposal .refs a').href"), "https://github.com/demo/index/pull/42");
    assert.equal(await run("document.querySelectorAll('.task').length"), 1, "the draft hasn't changed today");
    await screenshot("adjust-plan");
    await click("[data-action=apply-plan]");
    await until("!document.querySelector('dialog[open]') && document.querySelectorAll('.task').length === 2");
    assert.match(await run("document.querySelector('.task strong').textContent"), /Agree on the preview date/);
    await click(".task [data-action=planned]");
    await until("document.querySelector('#toast [data-action=recover]') && document.querySelectorAll('.task').length === 1");
    await click("#toast [data-action=recover]");
    await until("document.querySelectorAll('.task').length === 2 && !document.querySelector('[data-action=removed]')");
    await click(".task [data-action=planned]");
    await until("document.querySelectorAll('.task').length === 1");
    await click(".task [data-action=status]");
    await until("document.querySelector('#target').innerText.includes('index migration')");
    await run(`question.value = "Merged into main, shipping next rollout"; question.form.requestSubmit()`);
    await until("document.querySelector('[data-action=save-status]')");
    const readNote = () => readFileSync(join(project, "README.md"), "utf8");
    assert.doesNotMatch(readNote(), /merged into main/);
    await screenshot("status");
    await click("[data-action=save-status]");
    await until("document.querySelector('.task .latest') && !document.querySelector('[data-action=save-status]')");
    assert.match(readNote(), /## Progress\n- \d{4}-\d\d-\d\d: Index PR 42 merged into main/);
    await run(`question.value = "Fix search"; question.form.requestSubmit()`);
    await until("document.querySelector('[data-action=delegate]')");
    assert.deepEqual(delegated, []);
    await click("[data-action=delegate]");
    await until("document.querySelector('#conversation a[href=\"ghapp://sessions/new-work\"]')");
    assert.deepEqual(delegated, [[workspace, "Fix search"]]);
    await click(".task [data-action=task]");
    await click("[data-action=delete]");
    await click("[data-action=remove]");
    await until("!document.querySelector('.task')");
    await browser.loadURL(desk.url);
    await until("document.querySelector('#quick')");
    assert.equal(await run("document.querySelectorAll('.task').length"), 0, "manual changes stick after reload");
    await click("[data-action=removed]");
    await until("document.querySelectorAll('dialog[open] .recovery').length === 2");
    await screenshot("recently-removed");
    await click("[data-action=close]");
    await run(`document.querySelector('[name=question]').value='帮我把误删的plan加回来'; document.querySelector('#ask').requestSubmit()`);
    await until("document.querySelector('#proposal .recovery [data-action=recover]')");
    assert.equal(await run("document.querySelectorAll('.task').length"), 0);
    await click("#proposal .recovery [data-action=recover]");
    await until("document.querySelector('.task .latest') && !document.querySelector('#proposal .recovery')");
    assert.equal(await run("document.querySelector('.task .refs a').href"), "https://github.com/demo/index/pull/42");
    assert.equal(await run("document.querySelectorAll('.task').length"), 1);
    process.stdout.write("Personal Electron workflow passed\n");
}

void app.whenReady().then(testUI).catch(error => {
    console.error(error);
    process.exitCode = 1;
}).finally(async () => {
    browser?.destroy();
    await desk?.close();
    app.exit(process.exitCode || 0);
});
