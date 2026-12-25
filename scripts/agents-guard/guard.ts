import { remark } from "remark";
import remarkGfm from "remark-gfm";

/**
 * Repository paths created at runtime or by builds (gitignored or beside the
 * database). AGENTS.md may name them although a clean checkout lacks them.
 */
export const RUNTIME_PATHS: readonly string[] = [
    "data",
    "dist",
    "node_modules",
    "web/dist",
    "wallpapers",
    "icons",
];

interface MdNode {
    type: string;
    value?: unknown;
    url?: unknown;
    depth?: unknown;
    children?: MdNode[];
    position?: { start: { line: number } };
}

export interface CodeRef {
    value: string;
    line: number;
}

export interface MarkdownRefs {
    /** Inline code spans. */
    spans: CodeRef[];
    /** Inline code spans and fenced code block contents. */
    code: CodeRef[];
    links: CodeRef[];
    /** GitHub-style anchors of every heading, in document order. */
    anchors: string[];
}

export function parseMarkdown(markdown: string): MarkdownRefs {
    const root: MdNode = remark().use(remarkGfm).parse(markdown);
    const refs: MarkdownRefs = { spans: [], code: [], links: [], anchors: [] };
    const seen = new Map<string, number>();
    const walk = (node: MdNode) => {
        const line = node.position?.start.line ?? 0;
        const value = typeof node.value === "string" ? node.value : "";
        if (node.type === "inlineCode") {
            refs.spans.push({ value, line });
            refs.code.push({ value, line });
        } else if (node.type === "code") {
            refs.code.push({ value, line });
        } else if (node.type === "link" && typeof node.url === "string") {
            refs.links.push({ value: node.url, line });
        } else if (node.type === "heading") {
            const slug = slugify(textOf(node));
            const count = seen.get(slug) ?? 0;
            seen.set(slug, count + 1);
            refs.anchors.push(count === 0 ? slug : `${slug}-${count}`);
        }
        node.children?.forEach(walk);
    };
    walk(root);
    return refs;
}

function textOf(node: MdNode): string {
    if (typeof node.value === "string") return node.value;
    return (node.children ?? []).map(textOf).join("");
}

/** GitHub heading anchor: lowercase, drop punctuation and symbols, spaces to hyphens. */
export function slugify(heading: string): string {
    return heading.trim().toLowerCase()
        .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "")
        .replace(/ /g, "-");
}

/** Code spans that name repository paths: relative, containing `/`, no spaces or schemes. */
export function repoPathPatterns(spans: readonly CodeRef[]): CodeRef[] {
    return spans.flatMap(({ value, line }) => {
        if (!/^[\w.@{}*,\-/]+$/.test(value)) return [];
        if (!value.includes("/") || value.startsWith("/")) return [];
        if (value.startsWith("@")) return [];
        const path = value.replace(/^\.\//, "").replace(/\/$/, "");
        const runtime = RUNTIME_PATHS.some((dir) =>
            path === dir || path.startsWith(`${dir}/`)
        );
        if (runtime) return [];
        return expandBraces(value.replace(/^\.\//, "")).map((pattern) => ({
            value: pattern,
            line,
        }));
    });
}

/** Expands `{a,b}` groups (non-nested), e.g. `src/{a,b}.ts` to two paths. */
export function expandBraces(pattern: string): string[] {
    const match = /\{([^{}]*)\}/.exec(pattern);
    if (!match) return [pattern];
    const head = pattern.slice(0, match.index);
    const tail = pattern.slice(match.index + match[0].length);
    return match[1].split(",").flatMap((option) =>
        expandBraces(`${head}${option}${tail}`)
    );
}

/** `pnpm run <name>` references; a trailing `*` means "some script with this prefix". */
export function taskRefs(code: readonly CodeRef[]): CodeRef[] {
    return code.flatMap(({ value, line }) =>
        [...value.matchAll(/\bpnpm run ([\w:.\-*]+)/g)].map((m) => ({
            value: m[1],
            line,
        }))
    );
}

/** Environment variable names: `NAME=` assignments and bare `UPPER_SNAKE` spans. */
export function envRefs(spans: readonly CodeRef[]): CodeRef[] {
    return spans.flatMap(({ value, line }) => {
        const names = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(value)
            ? [value]
            : [...value.matchAll(/(?:^|\s)([A-Z][A-Z0-9_]*)=/g)].map((m) =>
                m[1]
            );
        return names.map((name) => ({ value: name, line }));
    });
}

/** Extracts declared environment variable names from `.env.example`-style files. */
export function extractEnvNamesFromDotEnv(content: string): string[] {
    const names = new Set<string>();
    for (
        const m of content.matchAll(
            /^[ \t]*#?[ \t]*(?:export[ \t]+)?([A-Z][A-Z0-9_]*)=/gm,
        )
    ) {
        names.add(m[1]);
    }
    return [...names];
}

/**
 * Extracts environment variable names explicitly accessed via `Deno.env.*` or
 * `process.env` in TS/TSX source code, ignoring unrelated uppercase constants.
 */
export function extractEnvNamesFromSource(content: string): string[] {
    const names = new Set<string>();
    const patterns = [
        /\bDeno\.env\.(?:get|has|set|delete)\s*\(\s*["'`]([A-Z][A-Z0-9_]*)["'`]/g,
        /\bprocess\.env\.([A-Z][A-Z0-9_]*)\b/g,
        /\bprocess\.env\[\s*["'`]([A-Z][A-Z0-9_]*)["'`]\s*\]/g,
    ];
    for (const pattern of patterns) {
        for (const m of content.matchAll(pattern)) {
            names.add(m[1]);
        }
    }
    return [...names];
}

/** Extracts environment variable names declared by `ENV` instructions in a Dockerfile. */
export function extractEnvNamesFromDockerfile(content: string): string[] {
    const names = new Set<string>();
    // Join backslash line continuations so multi-line ENV blocks parse as one instruction.
    const joined = content.replace(/\\\r?\n/g, " ");
    for (const line of joined.split(/\r?\n/)) {
        const match = /^\s*ENV\s+(.+)$/i.exec(line);
        if (!match) continue;
        const body = match[1].trim();
        if (body.includes("=")) {
            for (const m of body.matchAll(/(?:^|\s)([A-Z][A-Z0-9_]*)=/g)) {
                names.add(m[1]);
            }
        } else {
            const single = /^([A-Z][A-Z0-9_]*)\s+/.exec(body);
            if (single) names.add(single[1]);
        }
    }
    return [...names];
}

/** Extracts inline `KEY=value` environment variable assignments from `package.json` script definitions. */
export function extractEnvNamesFromScripts(
    scripts: Record<string, unknown>,
): string[] {
    const names = new Set<string>();
    for (const value of Object.values(scripts)) {
        const command = typeof value === "string"
            ? value
            : value && typeof value === "object" && "command" in value &&
                    typeof (value as { command: unknown }).command === "string"
            ? (value as { command: string }).command
            : null;
        if (!command) continue;
        for (const m of command.matchAll(/(?:^|[\s;&|])([A-Z][A-Z0-9_]*)=/g)) {
            names.add(m[1]);
        }
    }
    return [...names];
}

/** `Node 26+` / `Node.js 26+` minimum major version statements. */
export function nodeVersionRefs(markdown: string): CodeRef[] {
    return markdown.split("\n").flatMap((text, index) =>
        [...text.matchAll(/\bNode(?:\.js)? (\d+)(?:\.\d+\.\d+)?\+/g)].map((
            m,
        ) => ({
            value: m[1],
            line: index + 1,
        }))
    );
}

export interface PinnedVersion {
    source: string;
    version: string;
}

/** Node.js major versions pinned by Docker base images and `setup-node` steps. */
export function pinnedNodeVersions(
    source: string,
    content: string,
): PinnedVersion[] {
    const patterns = [
        /\bFROM\s+node:(\d+)/g,
        /\bnode-version:\s*["']?(\d+)/g,
    ];
    return patterns.flatMap((pattern) =>
        [...content.matchAll(pattern)].map((m) => ({ source, version: m[1] }))
    );
}

export interface RepoFacts {
    /** Resolves a repo-relative path or glob; true when at least one entry matches. */
    exists(pattern: string): Promise<boolean>;
    tasks: ReadonlySet<string>;
    envNames: ReadonlySet<string>;
    pinnedNode: readonly PinnedVersion[];
    /** Anchors of a repo-relative Markdown file, or null when it does not exist. */
    anchorsOf(path: string): Promise<readonly string[] | null>;
}

export interface Problem {
    file: string;
    line: number;
    message: string;
}

/** Checks the guide's own references: paths, scripts, env names, Node version and links. */
export async function checkGuide(
    file: string,
    markdown: string,
    facts: RepoFacts,
): Promise<Problem[]> {
    const refs = parseMarkdown(markdown);
    const problems: Problem[] = [];
    const report = (line: number, message: string) =>
        problems.push({ file, line, message });

    for (const { value, line } of repoPathPatterns(refs.spans)) {
        if (!await facts.exists(value)) {
            report(line, `path not found: ${value}`);
        }
    }
    for (const { value, line } of taskRefs(refs.code)) {
        const known = value.endsWith("*")
            ? [...facts.tasks].some((task) =>
                task.startsWith(value.slice(0, -1))
            )
            : facts.tasks.has(value);
        if (!known) {
            report(line, `pnpm script not defined in package.json: ${value}`);
        }
    }
    for (const { value, line } of envRefs(refs.spans)) {
        if (!facts.envNames.has(value)) {
            report(line, `environment variable not used by the repo: ${value}`);
        }
    }
    for (const { value, line } of nodeVersionRefs(markdown)) {
        for (const pinned of facts.pinnedNode) {
            if (pinned.version !== value) {
                report(
                    line,
                    `Node ${value}+ disagrees with ${pinned.source} (${pinned.version})`,
                );
            }
        }
    }
    problems.push(...await checkLinks(file, refs.links, refs.anchors, facts));
    return problems;
}

/**
 * Checks relative links of `file`; `ownAnchors` resolves same-file `#anchor`
 * links without another read.
 */
export async function checkLinks(
    file: string,
    links: readonly CodeRef[],
    ownAnchors: readonly string[],
    facts: RepoFacts,
): Promise<Problem[]> {
    const problems: Problem[] = [];
    for (const { value, line } of links) {
        if (/^[a-z][a-z+.-]*:/i.test(value)) continue;
        const [rawPath, rawAnchor] = value.split("#", 2);
        const path = rawPath ? resolveRelative(file, decodeURI(rawPath)) : file;
        const anchor = rawAnchor === undefined
            ? undefined
            : decodeURIComponent(rawAnchor);
        if (anchor === undefined || !path.endsWith(".md")) {
            if (rawPath && !await facts.exists(path)) {
                problems.push({
                    file,
                    line,
                    message: `link target not found: ${value}`,
                });
            }
            continue;
        }
        const anchors = path === file
            ? ownAnchors
            : await facts.anchorsOf(path);
        if (anchors === null) {
            problems.push({
                file,
                line,
                message: `link target not found: ${value}`,
            });
        } else if (!anchors.includes(anchor)) {
            problems.push({
                file,
                line,
                message: `anchor not found: ${value}`,
            });
        }
    }
    return problems;
}

/** Active Markdown docs checked for outbound links alongside `AGENTS.md`. */
export function isActiveDocPath(path: string): boolean {
    if (path === "README.md" || path === "scripts/e2e/README.md") return true;
    return path.startsWith("docs/") &&
        path.endsWith(".md") &&
        !path.startsWith("docs/plans/") &&
        !path.startsWith("docs/audits/");
}

/** Repo-relative path of `target` as linked from repo-relative `from`. */
export function resolveRelative(from: string, target: string): string {
    if (target.startsWith("/")) return target.replace(/^\/+/, "");
    const parts = from.split("/").slice(0, -1);
    for (const segment of target.split("/")) {
        if (segment === "" || segment === ".") continue;
        if (segment === "..") parts.pop();
        else parts.push(segment);
    }
    return parts.join("/");
}
