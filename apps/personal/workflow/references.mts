import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parsePrRefs, parseRemote, type PrRef, type RepoRef } from "../../../src/core/index.mjs";
import type { Context, Desk, Reference, Task, WorkContext } from "../contracts.js";

export const stepKey = (root: string, folder: string, source: string) =>
    createHash("sha256").update(`${root}\n${folder}\n${source.trim().replace(/\s+/g, " ").toLowerCase()}`).digest("hex");

export const prUrl = (ref: PrRef) =>
    `https://dev.azure.com/${encodeURIComponent(ref.org)}/${encodeURIComponent(ref.project)}/_git/${encodeURIComponent(ref.repo)}/pullrequest/${ref.prId}`;

export const githubPull = /^https:\/\/github\.com\/([a-z0-9][\w-]*\/[\w.-]+)\/pull\/([1-9]\d*)$/i;
export const isPull = (url: string) => githubPull.test(url) || parsePrRefs(url).some(ref => prUrl(ref) === url);

export function uniqueLinks(links: Reference[]): Reference[] {
    const byTarget = new Map<string, Reference>();
    for (const link of links) {
        const key = "url" in link ? link.url : link.document;
        if (!byTarget.has(key)) byTarget.set(key, link);
    }
    return [...byTarget.values()];
}

function web(value: string): string {
    if (!/^https:\/\//i.test(value) || value.length > 2000 || /[\\\x00-\x1f]/.test(value) || !URL.canParse(value)) return "";
    const url = new URL(value);
    return url.username || url.password ? "" : url.href;
}

export function pullLinks(value: string): Reference[] {
    const links: Reference[] = [];
    for (const [raw] of value.matchAll(/https:\/\/[^\s<>`"()[\]]+/gi)) {
        const url = web(raw);
        if (!url) continue;
        const [ado] = parsePrRefs(url);
        if (ado && /^[\w-]+$/.test(ado.org)) links.push({ label: `PR ${ado.prId}`, url: prUrl(ado) });
        const gh = /^https:\/\/github\.com\/([a-z0-9][\w-]*\/[\w.-]+)\/pull\/([1-9]\d*)\b/i.exec(url);
        if (gh) links.push({ label: `${gh[1]}#${gh[2]}`, url: `https://github.com/${gh[1]}/pull/${gh[2]}` });
    }
    for (const [, repo, id] of value.matchAll(/(?:^|[\s`([])([a-z0-9][\w-]*\/[\w.-]+)`?[ \t]*(?:PR[ \t]*)?#([1-9]\d*)\b/gim)) {
        links.push({ label: `${repo}#${id}`, url: `https://github.com/${repo}/pull/${id}` });
    }
    return uniqueLinks(links);
}

// An abbreviation is usable only when the workspace has a single matching ADO origin.
export function repoAliases(root: string): Map<string, RepoRef | null> {
    const result = new Map<string, RepoRef | null>();
    for (const group of ["ServiceRepos", "ClientLibraryRepos", "Docs&Miscellaneous"]) {
        const dir = join(root, group);
        if (!existsSync(dir) || !lstatSync(dir).isDirectory()) continue;
        for (const folder of readdirSync(dir, { withFileTypes: true })) {
            if (!folder.isDirectory()) continue;
            const git = join(dir, folder.name, ".git");
            const file = join(git, "config");
            if (!existsSync(file) || !lstatSync(git).isDirectory()) continue;
            const stat = lstatSync(file);
            if (!stat.isFile() || stat.size > 256 * 1024) continue;
            const origin = readFileSync(file, "utf8").split(/^\s*\[/m).find(s => /^remote\s+"origin"\]/i.test(s));
            const ref = parseRemote(origin?.match(/^\s*url\s*=\s*(.+)$/im)?.[1]);
            if (!ref) continue;
            const names = new Set([folder.name.toLowerCase(), ref.repo.toLowerCase()]);
            if (/(^|\.)infrastructure$/i.test(ref.repo)) names.add("infra");
            if (/^ResourceProvider(\.Agent)?$/i.test(ref.repo)) names.add(ref.repo.replace(/^ResourceProvider/i, "RP").toLowerCase());
            for (const name of names) {
                const old = result.get(name);
                result.set(name, old === undefined || (old && old.org === ref.org && old.project === ref.project && old.repo === ref.repo) ? ref : null);
            }
        }
    }
    return result;
}

function markdownDoc(folder: string, target: string, files: Map<string, string>, dir: string): Reference | undefined {
    let parts: string[];
    try {
        parts = target.split(/[?#]/)[0].split("/").map(part => decodeURIComponent(part)).filter(part => part !== ".");
    } catch (error) {
        if (error instanceof URIError) return;
        throw error;
    }
    if (!/\.md$/i.test(parts.at(-1) ?? "")) return;
    let path = dir;
    for (const [i, part] of parts.entries()) {
        if (!part || /[. ]$|[\\/:<>"|?*\x00-\x1f]/.test(part)) return;
        path = join(path, part);
        if (!existsSync(path)) return;
        const stat = lstatSync(path);
        if (i === parts.length - 1 ? !stat.isFile() : !stat.isDirectory()) return;
    }
    const document = `note:${folder}/${parts.join("/")}`;
    files.set(document, path);
    return { document, label: parts.at(-1)! };
}

function docsIn(value: string, note: Context, files: Map<string, string>, dir: string): Reference[] {
    const links: Reference[] = [];
    for (const [, name, target] of value.matchAll(/\[([^\]]{1,160})\]\(([^)\r\n]{1,2000})\)/g)) {
        const url = web(target);
        if (url) {
            if (!pullLinks(url).length) links.push({ label: name, url });
        } else {
            const doc = markdownDoc(note.folder, target, files, dir);
            if (doc) links.push({ ...doc, label: name.length > 60 ? doc.label : name });
        }
    }
    return uniqueLinks(links);
}

export function indexReferences(
    note: Context, root: string, markdown: string, rawSteps: Map<string, string>, aliases: Map<string, RepoRef | null>, files: Map<string, string>,
) {
    const dir = join(root, "Knowledge", note.folder);
    const docs = docsIn(markdown, note, files, dir);
    const designs = docs.filter(d => /design|proposal|spec\b|设计/i.test(d.label + ("document" in d ? d.document : d.url)));
    note.links = [...(designs.length ? designs : docs).slice(0, 2), { label: "Knowledge", document: `project:${note.folder}` }];
    const refs = pullLinks(markdown);
    for (const [, repo, id] of markdown.matchAll(/(?:^|[^\w.-])([\w.-]+)`?(?:,\s*(?:draft|active):)?[ \t]+(?:PR[ \t]*)?[#!]?(\d{4,10})\b/gim)) {
        const match = aliases.get(repo.toLowerCase());
        if (match) refs.push({ label: `PR ${id}`, url: prUrl({ ...match, prId: Number(id) }) });
    }
    const pulls = uniqueLinks(refs);
    for (const [source, raw] of rawSteps) {
        if (!note.next.includes(source) && !note.questions.some(q => source === `Clarify: ${q}`)) continue;
        const links = pullLinks(raw);
        let subject = "";
        for (const id of new Set(raw.match(/\b\d{4,10}\b/g))) {
            const matches = pulls.filter(r => "url" in r && r.url.endsWith(`/${id}`));
            if (matches.length !== 1) continue;
            links.push(matches[0]);
            subject ||= markdown.match(new RegExp(`\\b${id}\\s*\\((?!branch)([^)\\n]{3,160})\\)`, "i"))?.[1] ?? "";
        }
        const related = docsIn(raw, note, files, dir);
        note.steps[stepKey(root, note.folder, source)] = {
            subject, links: uniqueLinks([...links, ...related, ...note.links]).slice(0, 10),
        };
    }
}

// Keep a task's original evidence even after the step is checked off or rewritten in Knowledge.
export function rememberSources(state: Desk, notes: Context[]) {
    for (const task of state.tasks) {
        if (task.origin || !task.project) continue;
        const project = state.projects.find(p => p.id === task.project);
        const note = notes.find(n => n.folder === project?.folder);
        if (!note) continue;
        const source = task.notes.match(/^Knowledge: (.+)$/m)?.[1] ?? task.title;
        const key = task.knowledgeKey ?? stepKey(state.workspace, note.folder, source);
        if (note.steps[key]) {
            task.knowledgeKey = key;
            task.origin = note.steps[key];
        }
    }
}

export function taskContext(state: Desk, task: Task, notes: Context[]): WorkContext {
    const project = state.projects.find(p => p.id === task.project);
    const note = notes.find(n => n.folder === project?.folder);
    const step = note?.steps[task.knowledgeKey ?? stepKey(state.workspace, note.folder, task.title)] ?? task.origin;
    const linked = state.cards.filter(c => task.links.includes(c.id)).flatMap(c => c.parts.flatMap(part => {
        const url = part.prUrl || (part.source === "PR" ? part.url : "");
        return url ? pullLinks(url) : [];
    }));
    const content = `${task.title}\n${task.notes}`;
    const docs: Reference[] = [];
    for (const [, label, target] of content.matchAll(/\[([^\]]{1,160})\]\((https:\/\/[^)\s]+)\)/gi)) {
        const url = web(target);
        if (url && !pullLinks(url).length) docs.push({ label, url });
    }
    const links = uniqueLinks([...linked, ...pullLinks(content), ...docs, ...(step?.links ?? note?.links ?? [])]);
    const checked = links.flatMap(link => "url" in link && state.progress.pulls[link.url] ? [state.progress.pulls[link.url]] : []);
    const rollout = checked.some(p => p.status === "Merged") && /\b(?:release|rollout|deploy)\b|发布|部署/i.test(content);
    return {
        subject: checked.map(p => p.title).join(" · ") || step?.subject || project?.goal || note?.goal || "",
        caveat: rollout ? "Rollout not verified" : undefined, links,
    };
}
