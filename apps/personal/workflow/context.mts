import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Context } from "../contracts.js";
import { indexReferences, repoAliases } from "./references.mjs";

export interface Library {
    knowledge: Context[];
    guides: string[];
    hasProjectContext: boolean;
    files: Map<string, string>;
    problems: string[];
}

const plain = (line: string) => line.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/[`*]/g, "").trim().slice(0, 400);

export function contextFrom(folder: string, markdown: string, updated: number, rawSteps = new Map<string, string>()): Context {
    const lines = markdown.replace(/^\uFEFF/, "").split(/\r?\n/);
    const fields = new Map<string, string[]>();
    let section = "";
    for (const line of lines) {
        const header = line.match(/^##\s+(.+)/);
        if (header) section = header[1].trim().toLowerCase();
        else if (/^### /.test(line)) section = "";
        else if (section && (section === "goal" || /^(?:[-*]|\d+[.)])\s+/.test(line))) {
            const content = line.replace(/^(?:[-*]|\d+[.)])\s+/, "");
            if (section === "next steps" && /^\[x\]/i.test(content)) continue;
            const sentence = plain(content.replace(/^\[ \]\s*/, ""));
            if (!sentence) continue;
            const items = fields.get(section) ?? [];
            items.push(sentence);
            fields.set(section, items);
            if (section === "next steps") rawSteps.set(sentence, content);
            if (section === "open questions") rawSteps.set(`Clarify: ${sentence}`, content);
        }
    }
    return {
        folder, updated, title: plain(lines.find(line => line.startsWith("# "))?.slice(2) || folder),
        asOf: markdown.match(/^Last updated:\s*(\d{4}-\d\d-\d\d)/mi)?.[1] ?? "", links: [], steps: {},
        goal: (fields.get("goal") ?? []).join(" ").slice(0, 600),
        progress: (fields.get("progress") ?? []).slice(-4),
        decisions: (fields.get("decisions") ?? []).slice(-3).reverse(),
        next: (fields.get("next steps") ?? []).slice(0, 6),
        questions: (fields.get("open questions") ?? []).slice(0, 4),
    };
}

// Resolve document IDs locally; the renderer cannot pass an arbitrary path to the shell.
export function readLibrary(root: string): Library {
    const lib: Library = { knowledge: [], guides: [], hasProjectContext: false, files: new Map(), problems: [] };
    if (!root) return lib;
    if (!existsSync(root)) {
        lib.problems.push("Workspace unavailable. Reconnect the folder in Settings.");
        return lib;
    }
    let aliases: ReturnType<typeof repoAliases>;
    try {
        aliases = repoAliases(root);
    } catch (error) {
        lib.problems.push(`Repository links: ${(error as Error).message}`);
        aliases = new Map();
    }
    for (const name of ["Knowledge", "NoobsGuide", "ProjectContext"]) {
        const base = join(root, name);
        if (!existsSync(base)) continue;
        try {
            if (!lstatSync(base).isDirectory()) continue;
            if (name === "ProjectContext") {
                lib.hasProjectContext = true;
                lib.files.set("context", base);
                continue;
            }
            for (const entry of readdirSync(base, { withFileTypes: true })) {
                if (name === "NoobsGuide" && entry.isFile() && /\.md$/i.test(entry.name)) {
                    lib.guides.push(entry.name);
                    lib.files.set(`guide:${entry.name}`, join(base, entry.name));
                }
                if (name !== "Knowledge" || !entry.isDirectory()) continue;
                const file = join(base, entry.name, "README.md");
                if (!existsSync(file)) continue;
                try {
                    const stat = lstatSync(file);
                    if (!stat.isFile() || stat.size > 512 * 1024) {
                        lib.problems.push(`Skipped ${entry.name}: expected a README under 512 KB.`);
                        continue;
                    }
                    const raw = readFileSync(file, "utf8");
                    const steps = new Map<string, string>();
                    const note = contextFrom(entry.name, raw, stat.mtimeMs, steps);
                    lib.knowledge.push(note);
                    lib.files.set(`project:${entry.name}`, file);
                    indexReferences(note, root, raw, steps, aliases, lib.files);
                } catch (error) {
                    lib.problems.push(`${entry.name}: ${(error as Error).message}`);
                }
            }
        } catch (error) {
            lib.problems.push(`${name}: ${(error as Error).message}`);
        }
    }
    if (!lib.files.size && !lib.problems.length) lib.problems.push("No Knowledge, NoobsGuide or ProjectContext entries found here.");
    return lib;
}
