import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { promisify } from "node:util";
import { outsideEnv } from "../../../src/core/outside-env.mjs";
import { desktopLink, Invalid, object } from "./desk.mjs";

const exec = promisify(execFile);
const id = (value: unknown): value is string => typeof value === "string" && /^[\w-]{1,128}$/.test(value);
const sameFolder = (path: unknown, root: string) => typeof path === "string" && isAbsolute(path) && !relative(root, path);

async function desktop(args: string[], signal: AbortSignal) {
    const exe = [process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "Programs"), process.env.ProgramFiles]
        .map(dir => dir && join(dir, "GitHub Copilot", "github.exe"))
        .find(file => file && statSync(file, { throwIfNoEntry: false })?.isFile());
    if (!exe) throw new Invalid("Install GitHub Copilot Desktop for Windows to start a session.");
    try {
        const { stdout } = await exec(exe, args, { signal, timeout: 15_000, windowsHide: true, env: outsideEnv(), maxBuffer: 4_000_000 });
        return stdout;
    } catch (error) {
        signal.throwIfAborted();
        throw new Invalid(`Copilot Desktop couldn't run "${args[0]} ${args[1]}". Check the running app and its permissions.`, { cause: error });
    }
}

// The Desktop CLI's session new --repo accepts GitHub repositories, not local folder projects.
// A Desktop chat can create an empty folder session. It never receives the user's assignment.
export async function sendToDesktop(workspace: string, request: string, launcher: string | undefined, signal: AbortSignal, run = desktop) {
    if (!isAbsolute(workspace) || !statSync(workspace, { throwIfNoEntry: false })?.isDirectory()) {
        throw new Invalid("Reconnect the local workspace before starting a session.");
    }
    async function list(kind: "project" | "session") {
        const rows: unknown = JSON.parse(await run([kind, "list", "--json"], signal));
        if (!Array.isArray(rows)) throw new Invalid(`Cannot read the Desktop ${kind} list.`);
        return rows.map(object);
    }

    const [projects, existing] = await Promise.all([list("project"), list("session")]);
    const matches = projects.filter(p => p.container_kind === "folder" && sameFolder(p.main_repo_path, workspace));
    const project = matches[0]?.id;
    if (matches.length !== 1 || !id(project)) throw new Invalid(`Open ${workspace} as a folder project in Copilot Desktop first.`);
    const name = `Devis ${randomUUID().slice(0, 12)}`;
    const create = JSON.stringify({ name, project_id: project, session_kind: "project", execution_location: "local", coordinate_with_creator: false });
    const instruction = `As the Devis session launcher, call the native create_session tool once with ${create}. Leave kickoff unset. Only create this empty session; no other tools or work. If unavailable, report it and stop.`;
    const known = id(launcher) && existing.some(s => s.type === "chat" && s.id === launcher);
    await run(known ? ["session", "send", launcher, instruction] : ["chat", "new", "--prompt", instruction], signal);

    const before = new Set(existing.map(s => s.id));
    for (let i = 0; i < 30; i++) {
        if (i) await pause(1500, undefined, { signal });
        const sessions = await list("session");
        const fresh = sessions.filter(s => s.type === "session" && !before.has(s.id) && s.name === name);
        if (!fresh.length) continue;
        const target = fresh[0];
        if (fresh.length !== 1 || !id(target.id) || target.project_id !== project || !sameFolder(target.path, workspace)
            || typeof target.app_url !== "string" || !desktopLink.test(target.app_url) || (known && target.creator_session_id !== launcher)) {
            throw new Invalid("Could not confirm a new session in the chosen workspace. No assignment was sent.");
        }
        const creator = target.creator_session_id;
        const verified = id(creator) && sessions.some(s => s.type === "chat" && s.id === creator && (known || !before.has(s.id)));
        const title = request.split(/\r?\n/)[0].replace(/https?:\/\/\S+/gi, "").trim().slice(0, 38) || "Devis assignment";
        await run(["session", "rename", "--", target.id, title], signal);
        try {
            await run(["session", "send", "--mode", "interactive", "--", target.id, request], signal);
        } catch (error) {
            // The app might already have accepted it. Do not retry or include the prompt in an error.
            throw new Invalid(`Send not confirmed. Check "${title}" in Copilot Desktop before retrying.`, { cause: error });
        }
        return { url: target.app_url, title, launcher: verified ? creator : undefined };
    }
    throw new Invalid("Desktop did not confirm the folder session in time. Check the launcher chat. No assignment was sent.");
}
