import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

async function walkFiles(dir: string): Promise<string[]> {
    const out: string[] = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
        const fullPath = join(dir, entry.name);
        if (entry.isDirectory()) {
            out.push(...await walkFiles(fullPath));
        } else if (entry.isFile() && entry.name.endsWith(".ts")) {
            out.push(fullPath.replaceAll("\\", "/"));
        }
    }
    return out;
}
import { checkE2eCopyDecoupling } from "./copy-decoupling.ts";

// Business ownership is independent of CI partitions and Vitest's sequencer.
export const suites = {
    workspace: [
        "desktop-windows-geometry",
        "settings-keyboard-focus",
        "settings-titlebar-contrast",
        "dock-layout-touch",
        "desktop-windows",
        "dock",
        "library-windows",
        "ai-window",
        "apps-ordering",
    ],
    routing: ["navigation", "auth", "share", "guest-ai-auth"],
    documents: [
        "documents-tree",
        "document-vertical-layout",
        "documents-tree-dnd",
        "documents-library",
        "documents-editor-lifecycle",
        "document-vertical-print",
        "documents-focus",
        "documents-attachments",
        "documents-live-editing",
        "documents-lock",
        "documents-drafts",
        "documents-links",
        "documents-find",
        "documents-reading",
        "documents-readonly",
        "document-search",
        "document-import",
    ],
    wallpaper: ["wallpaper"],
    bundle: [
        "pwa",
        "bundle-loading",
    ],
    "home-masthead": [
        "home-masthead-tasks",
        "home-masthead-order",
        "home-masthead-document",
    ],
    supplemental: [
        "inline-ai-answer",
        "ui-feedback",
        "omnibox-unified",
        "shortcuts-documents-ask",
        "ask-accessibility-retry",
        "ai-conversation",
        "ai-images",
        "ai-appearance",
        "ai-zero-config",
        "settings-shortcuts",
        "shortcuts-search",
        "markdown-editor-loading",
    ],
} as const;

// Keep lock and lifecycle together so each gets a worker from the start.
const documentShard: Record<typeof suites.documents[number], "a" | "b" | "c"> = {
    "documents-tree": "a",
    "document-vertical-layout": "c",
    "documents-tree-dnd": "c",
    "documents-library": "c",
    "documents-editor-lifecycle": "b",
    "document-vertical-print": "c",
    "documents-focus": "c",
    "documents-attachments": "a",
    "documents-live-editing": "a",
    "documents-lock": "b",
    "documents-drafts": "c",
    "documents-links": "a",
    "documents-find": "a",
    "documents-reading": "c",
    "documents-readonly": "c",
    "document-search": "b",
    "document-import": "a",
};

// Execution partitions, not new affected business domains.
export const documentPartitions = {
    "documents-a": suites.documents.filter((name) => documentShard[name] === "a"),
    "documents-b": suites.documents.filter((name) => documentShard[name] === "b"),
    "documents-c": suites.documents.filter((name) => documentShard[name] === "c"),
} as const;

const supplementalShardA = [
    "ai-conversation",
    "omnibox-unified",
    "ai-images",
    "ask-accessibility-retry",
    "settings-shortcuts",
    "markdown-editor-loading",
];
const supplementalPartitions = {
    "supplemental-a": suites.supplemental.filter((name) => supplementalShardA.includes(name)),
    "supplemental-b": suites.supplemental.filter((name) => !supplementalShardA.includes(name)),
} as const;

// Keep the long dock and window geometry files on different runners.
const visualFiles = ["settings-keyboard-focus", "settings-titlebar-contrast"];
const workspaceShardB = [
    "desktop-windows-geometry",
    "library-windows",
    "ai-window",
    "apps-ordering",
];

export const workspacePartitions = {
    "workspace-a": suites.workspace.filter((name) =>
        !workspaceShardB.includes(name) && !visualFiles.includes(name)
    ),
    "workspace-b": suites.workspace.filter((name) => workspaceShardB.includes(name)),
    visual: suites.workspace.filter((name) => visualFiles.includes(name)),
} as const;

const partitions = {
    ...documentPartitions,
    ...workspacePartitions,
    ...supplementalPartitions,
};

export type Suite =
    | keyof typeof suites
    | keyof typeof partitions
    | "full"
    | "functional"
    | "apps"
    | "layout";

export function isPartition(name: string): name is keyof typeof partitions {
    return Object.hasOwn(partitions, name);
}

export function suiteFiles(suite: Suite): string[] {
    let names: readonly string[];
    if (suite === "full" || suite === "functional") {
        const all = [...new Set(Object.values(suites).flat())];
        names = suite === "full" ? all : all.filter((name) => !visualFiles.includes(name));
    } else if (suite === "apps") {
        names = suites.workspace.filter((name) =>
            /^(apps-|launcher$|home-launcher-)/.test(name)
        );
    } else if (suite === "layout") {
        names = suites.workspace.filter((name) =>
            visualFiles.includes(name) ||
            /^(dock(-layout-touch)?|desktop-windows(-geometry)?|library-windows)$/
                .test(name)
        );
    } else if (isPartition(suite)) {
        names = partitions[suite];
    } else {
        names = suites[suite];
    }
    return names.map((name) => `web/e2e/${name}.test.ts`);
}

type DeclaredSuite = keyof typeof suites;

export function selectedFiles(
    requested: readonly (Suite | "affected")[],
    affected: readonly string[],
): string[] {
    const files = new Set<string>();
    for (const suite of requested) {
        for (const file of suite === "affected" ? affected : suiteFiles(suite)) {
            files.add(file);
        }
    }
    return [...files];
}

// Prefixes are repository-relative directories (trailing slash is significant).
// Shared code/configuration deliberately has no narrow mapping: it selects full.
export const affectedMappings: readonly {
    prefix: string;
    suites: readonly DeclaredSuite[];
}[] = [
    {
        prefix: "web/src/features/library/",
        suites: [
            "workspace",
            "routing",
            "documents",
            "bundle",
            "home-masthead",
            "supplemental",
        ],
    },
    {
        prefix: "web/src/features/workspace/",
        suites: ["workspace", "documents", "bundle", "supplemental"],
    },
    {
        prefix: "web/src/features/app-library/",
        suites: ["workspace", "routing", "bundle", "supplemental"],
    },
    {
        prefix: "web/src/features/documents/",
        suites: [
            "workspace",
            "documents",
            "home-masthead",
            "supplemental",
            "bundle",
        ],
    },
    {
        prefix: "web/src/features/markdown-editor/",
        suites: [
            "workspace",
            "documents",
            "home-masthead",
            "supplemental",
            "bundle",
        ],
    },
    {
        prefix: "web/src/features/home-calm/",
        suites: ["workspace", "home-masthead", "bundle"],
    },
    {
        prefix: "web/src/features/home-masthead/",
        suites: [
            "workspace",
            "documents",
            "home-masthead",
            "supplemental",
            "bundle",
        ],
    },
    {
        prefix: "web/src/features/home-layouts/",
        suites: [
            "workspace",
            "documents",
            "home-masthead",
            "supplemental",
            "bundle",
        ],
    },
    {
        prefix: "web/src/features/omnibox/",
        suites: ["workspace", "routing", "supplemental", "bundle"],
    },
    {
        prefix: "web/src/features/ask/",
        suites: ["workspace", "routing", "supplemental", "bundle"],
    },
    {
        prefix: "web/src/features/admin/",
        suites: ["supplemental"],
    },
    {
        prefix: "web/src/features/ai-settings/",
        suites: ["supplemental"],
    },
    {
        prefix: "web/src/features/inline-ai/",
        suites: ["workspace", "routing", "supplemental", "bundle"],
    },
    {
        prefix: "web/src/features/shortcuts/",
        suites: ["workspace", "documents", "supplemental"],
    },
    {
        prefix: "web/src/features/share/",
        suites: ["routing", "documents", "home-masthead"],
    },
    {
        prefix: "web/src/components/wallpaper/",
        suites: ["wallpaper", "workspace"],
    },
];

export interface AffectedSelection {
    paths: string[];
    suites: Suite[];
    files: string[];
    reason: string;
}

/** Documentation locations do not feed the production build or browser E2E. */
function isE2eIndependentDocument(path: string): boolean {
    return path === "CHANGELOG.md" || path === "README.md" ||
        path === "AGENTS.md" ||
        path === "scripts/e2e/README.md" ||
        path === "scripts/e2e/BENCHMARKS.md" ||
        (path.startsWith("docs/") && path.endsWith(".md"));
}

/** Pure, conservative selection; one unknown path overrides all narrow matches. */
export function selectAffected(paths: readonly string[]): AffectedSelection {
    const changed = [...new Set(paths)].sort();
    if (!changed.length) {
        return { paths: [], suites: [], files: [], reason: "No changed paths" };
    }
    if (changed.every(isE2eIndependentDocument)) {
        return {
            paths: changed,
            suites: [],
            files: [],
            reason: "Only E2E-independent documentation changed",
        };
    }
    const selected = new Set<DeclaredSuite>();
    const unmapped: string[] = [];
    for (const path of changed) {
        if (isE2eIndependentDocument(path)) continue;
        const owners = (Object.keys(suites) as DeclaredSuite[]).filter((
            suite,
        ) => suiteFiles(suite).includes(path));
        const mapped = affectedMappings.filter(({ prefix }) =>
            path.startsWith(prefix)
        );
        if (!owners.length && !mapped.length) {
            unmapped.push(path);
            continue;
        }
        for (const suite of owners) selected.add(suite);
        for (const mapping of mapped) {
            for (const suite of mapping.suites) selected.add(suite);
        }
    }
    if (unmapped.length) {
        return {
            paths: changed,
            suites: ["full"],
            files: suiteFiles("full"),
            reason: `Unmapped/shared paths require full: ${
                JSON.stringify(unmapped)
            }`,
        };
    }
    const ordered = (Object.keys(suites) as DeclaredSuite[]).filter((suite) =>
        selected.has(suite)
    );
    return {
        paths: changed,
        suites: ordered,
        files: [...new Set(ordered.flatMap(suiteFiles))],
        reason: "Mapped changed paths and direct E2E owners",
    };
}


/** Expands selected affected suites into balanced CI execution shards. */
export function expandExecutionShards(selected: readonly Suite[]): Suite[] {
    if (selected.includes("full")) {
        return expandExecutionShards(Object.keys(suites) as DeclaredSuite[]);
    }
    const shards: Suite[] = [];
    const seen = new Set<Suite>();
    const push = (suite: Suite) => {
        if (!seen.has(suite)) {
            seen.add(suite);
            shards.push(suite);
        }
    };
    for (const suite of selected) {
        if (suite === "workspace") {
            push("workspace-a");
            push("workspace-b");
            push("visual");
        } else if (suite === "documents") {
            push("documents-a");
            push("documents-b");
            push("documents-c");
        } else if (suite === "supplemental") {
            push("supplemental-a");
            push("supplemental-b");
        } else {
            push(suite);
        }
    }
    return shards;
}

function checkAffectedMappings(): void {
    const prefixes = new Set<string>();
    const reachable = new Set<string>();
    for (const mapping of affectedMappings) {
        if (
            !mapping.prefix || !mapping.prefix.endsWith("/") ||
            prefixes.has(mapping.prefix)
        ) {
            throw new Error(
                `Invalid or duplicate affected prefix: ${mapping.prefix}`,
            );
        }
        prefixes.add(mapping.prefix);
        if (!mapping.suites.length) {
            throw new Error(`Empty affected mapping: ${mapping.prefix}`);
        }
        for (const suite of mapping.suites) {
            if (!Object.hasOwn(suites, suite)) {
                throw new Error(`Unknown affected suite: ${suite}`);
            }
            reachable.add(suite);
        }
    }
    for (const suite of Object.keys(suites)) {
        if (!reachable.has(suite)) {
            throw new Error(`Unreachable affected suite: ${suite}`);
        }
    }
}

/** The single Chromium entry; it applies `run.ts --timeout`. */
const BROWSER_ENTRY = "web/e2e/helpers/browser.ts";
const DIRECT_CHROMIUM =
    /import\s*\{[^}]*\bchromium\b[^}]*\}\s*from\s*["']playwright["']/;

export async function checkSuites(): Promise<void> {
    checkAffectedMappings();
    const declared = new Set(suiteFiles("full"));
    const scheduled = expandExecutionShards(["full"]).flatMap(suiteFiles);
    if (scheduled.length !== declared.size || new Set(scheduled).size !== declared.size ||
        scheduled.some((file) => !declared.has(file))) {
        throw new Error("CI shards must cover every E2E file exactly once");
    }
    const actual = new Set<string>();
    const directChromium: string[] = [];
    for (const filePath of await walkFiles("web/e2e")) {
        if (filePath.endsWith(".test.ts")) actual.add(filePath);
        if (filePath === BROWSER_ENTRY) continue;
        const source = await readFile(filePath, "utf8");
        if (DIRECT_CHROMIUM.test(source)) directChromium.push(filePath);
    }
    const missing = [...actual].filter((file) => !declared.has(file));
    const stale = [...declared].filter((file) => !actual.has(file));
    for (const [name, files] of Object.entries(suites)) {
        if (files.length !== new Set(files).size) {
            throw new Error(`Duplicate E2E files in ${name}`);
        }
    }
    if (missing.length || stale.length) {
        throw new Error(
            `E2E manifest mismatch. Unlisted: ${
                missing.join(", ") || "none"
            }; missing on disk: ${
                stale.join(", ") || "none"
            }. Update scripts/e2e/suites.ts.`,
        );
    }
    if (directChromium.length) {
        throw new Error(
            `Import chromium from ${BROWSER_ENTRY}, not "playwright", so run.ts --timeout applies: ${
                directChromium.join(", ")
            }`,
        );
    }
    await checkE2eCopyDecoupling();
}
