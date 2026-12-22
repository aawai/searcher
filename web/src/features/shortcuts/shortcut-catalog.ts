import type { EngineId } from "@shared/engines.ts";
import type { ThemeId } from "@shared/contracts.ts";
import { routes } from "../../app/routes.ts";
import type { LibraryRequest } from "../library/library-request.ts";

export type ShortcutScope = "global" | "search" | "ask" | "documents";
export type ShortcutPlatform = "mac" | "other";
export type ShortcutBinding = {
    modifiers?: readonly ("mod" | "shift" | "alt")[];
    key: string;
};
export type KeyboardShortcutDefinition = {
    id: string;
    kind: "keyboard";
    section: ShortcutScope;
    action: string;
    context: string;
    description?: string;
    binding: ShortcutBinding;
};

export const SHORTCUTS = {
    focusSearchSlash: {
        id: "focus-search-slash",
        kind: "keyboard",
        section: "global",
        action: "聚焦主搜索框",
        context: "首页",
        description: "输入文字时不触发",
        binding: { key: "/" },
    },
    commandPalette: {
        id: "command-palette",
        kind: "keyboard",
        section: "global",
        action: "快速启动器",
        context: "全局",
        description: "全局搜索并直达（文档正文中用于插入链接）",
        binding: { key: "k", modifiers: ["mod"] },
    },
    toggleDock: {
        id: "toggle-dock",
        kind: "keyboard",
        section: "global",
        action: "聚焦任务栏",
        context: "需要登录",
        binding: { key: ".", modifiers: ["mod"] },
    },
    searchNewTab: {
        id: "search-new-tab",
        kind: "keyboard",
        section: "search",
        action: "新标签页搜索",
        context: "主搜索框",
        binding: { key: "Enter", modifiers: ["mod"] },
    },
    searchAskAi: {
        id: "search-ask-ai",
        kind: "keyboard",
        section: "search",
        action: "向 AI 提问",
        context: "主搜索框",
        description: "需配置 AI 模型",
        binding: { key: "Enter", modifiers: ["alt"] },
    },
    searchCapture: {
        id: "search-capture",
        kind: "keyboard",
        section: "search",
        action: "快速记文档",
        context: "主搜索框",
        description: "新建文档（需登录）",
        binding: { key: "Enter", modifiers: ["shift"] },
    },
    askFind: {
        id: "ask-find",
        kind: "keyboard",
        section: "ask",
        action: "搜索当前对话",
        context: "AI",
        description: "其他页面保留浏览器默认查找",
        binding: { key: "f", modifiers: ["mod"] },
    },
    noteSave: {
        id: "note-save",
        kind: "keyboard",
        section: "documents",
        action: "手动保存",
        context: "文档正文编辑器",
        binding: { key: "s", modifiers: ["mod"] },
    },
    noteBold: {
        id: "note-bold",
        kind: "keyboard",
        section: "documents",
        action: "粗体",
        context: "文档正文编辑器",
        binding: { key: "b", modifiers: ["mod"] },
    },
    noteItalic: {
        id: "note-italic",
        kind: "keyboard",
        section: "documents",
        action: "斜体",
        context: "文档正文编辑器",
        binding: { key: "i", modifiers: ["mod"] },
    },
    noteLink: {
        id: "note-link",
        kind: "keyboard",
        section: "documents",
        action: "插入链接",
        context: "文档正文编辑器",
        binding: { key: "k", modifiers: ["mod"] },
    },
    noteStrike: {
        id: "note-strike",
        kind: "keyboard",
        section: "documents",
        action: "删除线",
        context: "文档正文编辑器",
        binding: { key: "x", modifiers: ["mod", "shift"] },
    },
    noteAiAssist: {
        id: "note-ai-assist",
        kind: "keyboard",
        section: "documents",
        action: "AI 写作辅助",
        context: "文档正文编辑器",
        description: "需配置 AI 模型",
        binding: { key: "j", modifiers: ["mod"] },
    },
    noteTableToolbar: {
        id: "note-table-toolbar",
        kind: "keyboard",
        section: "documents",
        action: "聚焦表格工具栏",
        context: "表格单元格内",
        binding: { key: "F10", modifiers: ["alt"] },
    },
} as const satisfies Record<string, KeyboardShortcutDefinition>;
export const KEYBOARD_SHORTCUTS: readonly KeyboardShortcutDefinition[] = Object
    .values(SHORTCUTS);

export type SearchCommandTarget =
    | { type: "engine"; engine: EngineId }
    | { type: "mode"; mode: "ai" }
    | { type: "theme"; theme: ThemeId }
    | { type: "route"; to: string }
    | { type: "library"; request: LibraryRequest }
    | { type: "apps" };
export type SearchQuickCommand = {
    id: string;
    prefix: `/${string}`;
    action: string;
    target: SearchCommandTarget;
    /** Needs a signed-in user: guests never see it. */
    requiresUser?: boolean;
};
export const SEARCH_QUICK_COMMANDS: readonly SearchQuickCommand[] = [
    {
        id: "google",
        prefix: "/g",
        action: "Google 搜索",
        target: { type: "engine", engine: "google" },
    },
    {
        id: "bing",
        prefix: "/b",
        action: "Bing 搜索",
        target: { type: "engine", engine: "bing" },
    },
    {
        id: "baidu",
        prefix: "/ba",
        action: "百度搜索",
        target: { type: "engine", engine: "baidu" },
    },
    {
        id: "duckduckgo",
        prefix: "/d",
        action: "DuckDuckGo 搜索",
        target: { type: "engine", engine: "duckduckgo" },
    },
    {
        id: "ai",
        prefix: "/ai",
        action: "AI",
        target: { type: "mode", mode: "ai" },
        requiresUser: true,
    },
    {
        id: "theme-light",
        prefix: "/light",
        action: "浅色主题",
        target: { type: "theme", theme: "light" },
    },
    {
        id: "theme-dark",
        prefix: "/dark",
        action: "深色主题",
        target: { type: "theme", theme: "dark" },
    },
    {
        id: "theme-system",
        prefix: "/system",
        action: "跟随系统",
        target: { type: "theme", theme: "system" },
    },
    {
        id: "theme-high-contrast-light",
        prefix: "/hc-light",
        action: "高对比浅色",
        target: { type: "theme", theme: "high-contrast-light" },
    },
    {
        id: "theme-high-contrast-dark",
        prefix: "/hc-dark",
        action: "高对比深色",
        target: { type: "theme", theme: "high-contrast-dark" },
    },
    {
        id: "wallpaper",
        prefix: "/wallpaper",
        action: "更换壁纸",
        target: { type: "route", to: routes.settings("appearance") },
    },
    {
        id: "settings",
        prefix: "/settings",
        action: "打开设置",
        target: { type: "route", to: routes.settings() },
    },
    {
        id: "shortcuts",
        prefix: "/shortcuts",
        action: "查看快捷键",
        target: { type: "route", to: routes.settings("shortcuts") },
    },
    {
        id: "trash",
        prefix: "/trash",
        action: "打开回收站",
        target: { type: "route", to: routes.trash },
        requiresUser: true,
    },
    {
        id: "docs",
        prefix: "/docs",
        action: "打开文档",
        target: { type: "library", request: "notes" },
        requiresUser: true,
    },
    {
        id: "notes",
        prefix: "/notes",
        action: "打开文档",
        target: { type: "library", request: "notes" },
        requiresUser: true,
    },
    {
        id: "apps",
        prefix: "/apps",
        action: "打开应用",
        target: { type: "apps" },
        requiresUser: true,
    },
];

/** Engine prefixes and /ai are followed by a query; every other command stands alone. */
export function commandTakesQuery(command: SearchQuickCommand): boolean {
    return command.target.type === "engine" || command.target.type === "mode";
}

export type SearchCommandContext = { aiAvailable: boolean; signedIn: boolean };

/**
 * Commands listed for input that is still a command token: "/" lists all, more
 * characters filter by prefix or by a substring of the action. Once whitespace
 * follows the token the input is arguments, not a command list. /ai needs an
 * available model; account commands need a signed-in user.
 */
export function matchSearchCommands(
    raw: string,
    context: SearchCommandContext,
): SearchQuickCommand[] {
    const text = raw.trimStart();
    if (!text.startsWith("/") || /\s/.test(text)) return [];
    const token = text.toLowerCase();
    return SEARCH_QUICK_COMMANDS.filter((command) => {
        if (command.target.type === "mode" && !context.aiAvailable) {
            return false;
        }
        if (command.requiresUser && !context.signedIn) return false;
        return command.prefix.startsWith(token) ||
            (token.length > 1 &&
                command.action.toLowerCase().includes(token.slice(1)));
    });
}

export function parseCommandPrefix(raw: string) {
    const trimmedLead = raw.trimStart();
    const token = /^\S+/.exec(trimmedLead)?.[0];
    const definition = SEARCH_QUICK_COMMANDS.find((entry) =>
        entry.prefix === token?.toLowerCase()
    );
    if (!definition) return null;
    const separator =
        /^\s*/.exec(trimmedLead.slice(definition.prefix.length))![0];
    const prefix = trimmedLead.slice(
        0,
        definition.prefix.length + separator.length,
    );
    return {
        command: definition.prefix.slice(1),
        rest: trimmedLead.slice(prefix.length).trim(),
        isAi: definition.target.type === "mode",
        targetEngine: definition.target.type === "engine"
            ? definition.target.engine
            : undefined,
        hasSpace: separator.length > 0,
        prefix,
    };
}

export function getShortcutPlatform(): ShortcutPlatform {
    return typeof navigator !== "undefined" &&
            /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent)
        ? "mac"
        : "other";
}

export function formatShortcut(
    binding: ShortcutBinding,
    platform = getShortcutPlatform(),
): string {
    const modifiers = binding.modifiers ?? [];
    const keys: string[] = [];
    if (modifiers.includes("mod")) keys.push(platform === "mac" ? "⌘" : "Ctrl");
    if (modifiers.includes("alt")) keys.push(platform === "mac" ? "⌥" : "Alt");
    if (modifiers.includes("shift")) {
        keys.push(platform === "mac" ? "⇧" : "Shift");
    }
    keys.push(
        binding.key.length === 1 ? binding.key.toUpperCase() : binding.key,
    );
    return keys.join(platform === "mac" ? " " : " + ");
}

export function formatShortcutAccessible(
    binding: ShortcutBinding,
    platform = getShortcutPlatform(),
): string {
    return formatShortcut(binding, platform).replace("⌘", "Command").replace(
        "⌥",
        "Option",
    ).replace("⇧", "Shift");
}

type ShortcutEvent =
    & Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">
    & { isComposing?: boolean; defaultPrevented?: boolean };
export function matchesShortcut(
    event: ShortcutEvent,
    binding: ShortcutBinding,
): boolean {
    if (event.isComposing || event.defaultPrevented) return false;
    const modifiers = binding.modifiers ?? [];
    const mod = modifiers.includes("mod");
    return event.key.toLowerCase() === binding.key.toLowerCase() &&
        (event.metaKey || event.ctrlKey) === mod &&
        !(event.metaKey && event.ctrlKey) &&
        event.shiftKey === modifiers.includes("shift") &&
        event.altKey === modifiers.includes("alt");
}

export function isEditableShortcutTarget(target: EventTarget | null): boolean {
    if (typeof Element === "undefined" || !(target instanceof Element)) {
        return false;
    }
    const control = target.closest("input, textarea, select, [role='textbox']");
    if (control) return true;
    const editable = target.closest("[contenteditable]");
    return editable instanceof HTMLElement && editable.isContentEditable;
}
