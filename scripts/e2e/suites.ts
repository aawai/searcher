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

// File paths live here once. Vitest file parallelism schedules files in order,
// so every suite lists files longest-first (per-file JUnit time, jobs=4,
// 2026-11-03): long files start early instead of extending the tail. Order
// only schedules; it never changes coverage, and files share no state.
export const suites = {
    workspace: [
        "desktop-windows-geometry",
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
        "settings-shortcuts",
        "shortcuts-search",
        "markdown-editor-loading",
    ],
} as const;

const documentsShardA = new Set<string>([
    "documents-tree",
    "documents-library",
    "document-vertical-layout",
    "documents-attachments",
]);

// Execution partitions, not new affected business domains.
export const documentPartitions = {
    "documents-a": suites.documents.filter((name) => documentsShardA.has(name)),
    "documents-b": suites.documents.filter((name) =>
        !documentsShardA.has(name)
    ),
} as const;

// Workspace CI shards, balanced by per-file JUnit time.
const workspaceShardB = new Set<string>([
    "desktop-windows-geometry",
    "desktop-windows",
    "ai-window",
]);

export const workspacePartitions = {
    "workspace-a": suites.workspace.filter((name) =>
        !workspaceShardB.has(name)
    ),
    "workspace-b": suites.workspace.filter((name) => workspaceShardB.has(name)),
} as const;

const partitions: Record<string, readonly string[]> = {
    ...documentPartitions,
    ...workspacePartitions,
};

export type Suite =
    | keyof typeof suites
    | keyof typeof documentPartitions
    | keyof typeof workspacePartitions
    | "full"
    | "apps"
    | "layout";

export function isPartition(name: string): boolean {
    return Object.hasOwn(partitions, name);
}

export function suiteFiles(suite: Suite): string[] {
    let names: readonly string[];
    if (suite === "full") {
        const all = [...new Set(Object.values(suites).flat())];
        names = all.toSorted((a, b) =>
            FULL_FILE_WEIGHTS[b] - FULL_FILE_WEIGHTS[a]
        );
    } else if (suite === "apps") {
        names = suites.workspace.filter((name) =>
            /^(apps-|launcher$|home-launcher-)/.test(name)
        );
    } else if (suite === "layout") {
        names = suites.workspace.filter((name) =>
            /^(dock(-layout-touch)?|desktop-windows(-geometry)?|library-windows)$/
                .test(name)
        );
    } else if (isPartition(suite)) {
        names = partitions[suite];
    } else {
        names = suites[suite as keyof typeof suites];
    }
    return names.map((name) => `web/e2e/${name}.test.ts`);
}

type DeclaredSuite = keyof typeof suites;
type DeclaredFileName = (typeof suites)[DeclaredSuite][number];

/** Per-file JUnit duration (seconds, jobs=4) used to order `full` longest-first. */
export const FULL_FILE_WEIGHTS: Readonly<Record<DeclaredFileName, number>> = {
    "ui-feedback": 57,
    "ai-window": 51,
    "navigation": 50,
    "library-windows": 48,
    "wallpaper": 45,
    "dock-layout-touch": 43,
    "inline-ai-answer": 41,
    "omnibox-unified": 41,
    "desktop-windows": 40,
    "desktop-windows-geometry": 39,
    "documents-tree": 34,
    "dock": 33,
    "documents-tree-dnd": 28,
    "home-masthead-tasks": 27,
    "documents-library": 28,
    "documents-editor-lifecycle": 26,
    "document-vertical-print": 22,
    "document-vertical-layout": 31,
    "documents-focus": 20,
    "documents-attachments": 18,
    "shortcuts-documents-ask": 18,
    "shortcuts-search": 16,
    "apps-ordering": 15,
    "auth": 14,
    "home-masthead-document": 12,
    "ask-accessibility-retry": 11,
    "documents-live-editing": 9,
    "pwa": 9,
    "settings-shortcuts": 7,
    "share": 6,
    "documents-lock": 6,
    "bundle-loading": 6,
    "home-masthead-order": 6,
    "markdown-editor-loading": 5,
    "guest-ai-auth": 4,
};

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

const FULL_EXECUTION_SHARDS: readonly Suite[] = [
    "workspace-a",
    "workspace-b",
    "documents-a",
    "documents-b",
    "routing",
    "supplemental",
    "wallpaper",
    "home-masthead",
];

/** Expands selected affected suites into balanced CI execution shards. */
export function expandExecutionShards(selected: readonly Suite[]): Suite[] {
    if (!selected.length) return [];
    if (selected.includes("full")) return [...FULL_EXECUTION_SHARDS];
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
        } else if (suite === "documents") {
            push("documents-a");
            push("documents-b");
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
