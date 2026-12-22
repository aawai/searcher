import type { DocumentSummaryDto } from "@shared/documents.ts";
import { firstCommandPreviewLine } from "@shared/command-preview.ts";
import type { PersonalSearchAppDto } from "@shared/personal-search.ts";
import {
    type CalculatorResult,
    evaluateArithmetic,
} from "../../lib/calculator.ts";
import type { AiConversationDto } from "../ask/types.ts";
import {
    SEARCH_QUICK_COMMANDS,
    type SearchQuickCommand,
} from "../shortcuts/shortcut-catalog.ts";
import type { WindowId, WindowItem } from "../windowing/window-context.tsx";

export { type CalculatorResult, evaluateArithmetic };

export type PaletteWindowTarget = "home" | WindowId;

export type CommandPaletteItem =
    | { kind: "calculator"; result: CalculatorResult }
    | {
        kind: "snippet";
        document: DocumentSummaryDto;
        command: string;
        preview: string;
        lang: string | null;
    }
    | { kind: "document"; document: DocumentSummaryDto }
    | { kind: "app"; app: PersonalSearchAppDto }
    | { kind: "conversation"; conversation: AiConversationDto }
    | {
        kind: "window";
        windowId: PaletteWindowTarget;
        label: string;
        statusLabel: string | null;
    }
    | { kind: "command"; command: SearchQuickCommand };

export type CommandPaletteGroupId =
    | "calculator"
    | "snippet"
    | "document"
    | "app"
    | "conversation"
    | "window"
    | "command";

export interface CommandPaletteGroup {
    id: CommandPaletteGroupId;
    label: string;
    items: readonly CommandPaletteItem[];
}

export interface CommandPaletteInput {
    query: string;
    signedIn: boolean;
    aiAvailable: boolean;
    documents: readonly DocumentSummaryDto[];
    apps: readonly PersonalSearchAppDto[];
    conversations: readonly AiConversationDto[];
    windows?: readonly WindowItem[];
    activeWindowId?: WindowId | null;
    isHomeActive?: boolean;
}

interface WorkspaceWindowEntry {
    id: PaletteWindowTarget;
    label: string;
    keywords: readonly string[];
    requiresUser: boolean;
}

export const WORKSPACE_WINDOW_ENTRIES: readonly WorkspaceWindowEntry[] = [
    {
        id: "home",
        label: "首页",
        keywords: ["home", "desktop", "桌面", "首页", "主页"],
        requiresUser: false,
    },
    {
        id: "apps",
        label: "应用",
        keywords: ["apps", "launcher", "应用", "网站", "书签"],
        requiresUser: true,
    },
    {
        id: "notes",
        label: "文档",
        keywords: ["notes", "documents", "docs", "笔记", "文档"],
        requiresUser: true,
    },
    {
        id: "ai",
        label: "AI",
        keywords: ["ai", "ask", "chat", "问答", "对话", "助手"],
        requiresUser: true,
    },
    {
        id: "settings",
        label: "设置",
        keywords: ["settings", "preferences", "设置", "偏好", "外观"],
        requiresUser: false,
    },
    {
        id: "trash",
        label: "回收站",
        keywords: ["trash", "recycle", "回收站", "已删除"],
        requiresUser: true,
    },
];

const MAX_CONVERSATION_ITEMS = 5;

function resolveWindowStatus(
    entry: WorkspaceWindowEntry,
    input: CommandPaletteInput,
): string | null {
    if (entry.id === "home") {
        return input.isHomeActive ? "当前" : null;
    }
    if (input.activeWindowId === entry.id) return "当前";
    const win = input.windows?.find((item) => item.id === entry.id);
    if (!win) return null;
    return win.status === "minimized" ? "已最小化" : "已打开";
}

function filterWindows(input: CommandPaletteInput): CommandPaletteItem[] {
    const query = input.query.trim().toLowerCase();
    return WORKSPACE_WINDOW_ENTRIES
        .filter((entry) => {
            if (entry.requiresUser && !input.signedIn) return false;
            if (!query) return true;
            if (entry.label.toLowerCase().includes(query)) return true;
            return entry.keywords.some((kw) => kw.includes(query));
        })
        .map((entry) => ({
            kind: "window" as const,
            windowId: entry.id,
            label: entry.label,
            statusLabel: resolveWindowStatus(entry, input),
        }));
}

function filterConversations(
    input: CommandPaletteInput,
): CommandPaletteItem[] {
    if (!input.signedIn) return [];
    const query = input.query.trim().toLowerCase();
    return input.conversations
        .filter((conv) => conv.deletedAt == null)
        .filter((conv) => !query || conv.title.toLowerCase().includes(query))
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, MAX_CONVERSATION_ITEMS)
        .map((conversation) => ({
            kind: "conversation" as const,
            conversation,
        }));
}

const EMPTY_STATE_WINDOW_DUPLICATE_COMMAND_IDS = new Set([
    "notes",
    "apps",
    "ai",
    "settings",
    "trash",
]);

function filterCommands(input: CommandPaletteInput): CommandPaletteItem[] {
    const query = input.query.trim().toLowerCase();
    const withoutSlash = query.startsWith("/") ? query.slice(1) : query;

    return SEARCH_QUICK_COMMANDS
        .filter((command) => {
            if (command.target.type === "mode" && !input.aiAvailable) {
                return false;
            }
            if (command.requiresUser && !input.signedIn) return false;
            if (!query) {
                return !EMPTY_STATE_WINDOW_DUPLICATE_COMMAND_IDS.has(
                    command.id,
                );
            }
            if (query.startsWith("/")) {
                return command.prefix.startsWith(query) ||
                    (withoutSlash.length > 0 &&
                        command.action.toLowerCase().includes(withoutSlash));
            }
            return command.prefix.slice(1).includes(query) ||
                command.action.toLowerCase().includes(query);
        })
        .map((command) => ({
            kind: "command" as const,
            command,
        }));
}

export function buildCommandPaletteGroups(
    input: CommandPaletteInput,
): CommandPaletteGroup[] {
    const trimmed = input.query.trim();
    const groups: CommandPaletteGroup[] = [];
    const push = (
        id: CommandPaletteGroupId,
        label: string,
        items: readonly CommandPaletteItem[],
    ) => {
        if (items.length > 0) groups.push({ id, label, items });
    };

    if (!trimmed) {
        push("window", "窗口", filterWindows(input));
        push("conversation", "最近对话", filterConversations(input));
        push("command", "命令", filterCommands(input));
        return groups;
    }

    const calcResult = evaluateArithmetic(trimmed);
    if (calcResult) {
        push("calculator", "计算", [{
            kind: "calculator",
            result: calcResult,
        }]);
    }
    if (input.signedIn) {
        const snippets: CommandPaletteItem[] = [];
        const docs: CommandPaletteItem[] = [];
        for (const document of input.documents) {
            if (document.kind === "snippet" && document.primaryCommand) {
                snippets.push({
                    kind: "snippet",
                    document,
                    command: document.primaryCommand,
                    preview: firstCommandPreviewLine(
                        document.primaryCommand,
                        document.primaryCommandLang,
                    ),
                    lang: document.primaryCommandLang,
                });
            } else {
                docs.push({ kind: "document", document });
            }
        }
        push("snippet", "片段", snippets);
        push("document", "文档", docs);
        push(
            "app",
            "应用",
            input.apps.map((app) => ({ kind: "app", app })),
        );
    }
    push("conversation", "最近对话", filterConversations(input));
    push("window", "窗口", filterWindows(input));
    push("command", "命令", filterCommands(input));
    return groups;
}

export function paletteItemId(item: CommandPaletteItem): string {
    switch (item.kind) {
        case "calculator":
            return `calc:${item.result.expression}`;
        case "snippet":
            return `snippet:${item.document.id}`;
        case "document":
            return `doc:${item.document.id}`;
        case "app":
            return `app:${item.app.id}`;
        case "conversation":
            return `conv:${item.conversation.id}`;
        case "window":
            return `win:${item.windowId}`;
        case "command":
            return `cmd:${item.command.id}`;
    }
}

export function flattenPaletteGroups(
    groups: readonly CommandPaletteGroup[],
): CommandPaletteItem[] {
    return groups.flatMap((group) => group.items);
}

export function movePaletteSelection(
    items: readonly CommandPaletteItem[],
    currentId: string | null,
    direction: "next" | "prev",
): string | null {
    if (items.length === 0) return null;
    const index = currentId === null
        ? -1
        : items.findIndex((item) => paletteItemId(item) === currentId);
    const nextIndex = index === -1
        ? (direction === "next" ? 0 : items.length - 1)
        : (index + (direction === "next" ? 1 : -1) + items.length) %
            items.length;
    return paletteItemId(items[nextIndex]);
}

export function resolvePaletteSelection(
    items: readonly CommandPaletteItem[],
    currentId: string | null,
): string | null {
    if (items.length === 0) return null;
    return currentId !== null &&
            items.some((item) => paletteItemId(item) === currentId)
        ? currentId
        : paletteItemId(items[0]);
}
