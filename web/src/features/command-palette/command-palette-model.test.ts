import { assertEquals } from "@std/assert";
import type { DocumentSummaryDto } from "@shared/documents.ts";
import type { PersonalSearchAppDto } from "@shared/personal-search.ts";
import type { AiConversationDto } from "../ask/types.ts";
import {
    buildCommandPaletteGroups,
    evaluateArithmetic,
    flattenPaletteGroups,
    movePaletteSelection,
    paletteItemId,
    resolvePaletteSelection,
} from "./command-palette-model.ts";

const SAMPLE_DOCS: DocumentSummaryDto[] = [
    {
        id: "doc-1",
        title: "设计规范",
        displayTitle: "设计规范",
        snippet: "配色与排版规则",
        notebookId: null,
        isFavorite: false,
        isHomeFixed: true,
        homeSortOrder: 0,
        createdAt: 1000,
        updatedAt: 2000,
    },
    {
        id: "doc-2",
        title: "周报",
        displayTitle: "周报",
        snippet: "本周进展",
        notebookId: "nb-1",
        notebookName: "工作",
        isFavorite: true,
        isHomeFixed: false,
        homeSortOrder: 1,
        createdAt: 1000,
        updatedAt: 3000,
    },
];

const SAMPLE_APPS: PersonalSearchAppDto[] = [
    {
        id: "app-1",
        name: "GitHub",
        url: "https://github.com",
        groupId: null,
        iconAssetId: null,
        iconSource: "default",
        openMode: "new_tab",
    },
];

const SAMPLE_CONVERSATIONS: AiConversationDto[] = [
    {
        id: "conv-1",
        userId: "u-1",
        title: "Rust 异步编程讨论",
        historyEnabled: true,
        createdAt: 1000,
        updatedAt: 5000,
    },
    {
        id: "conv-2",
        userId: "u-1",
        title: "周末旅行计划",
        historyEnabled: true,
        createdAt: 1000,
        updatedAt: 7000,
    },
    {
        id: "conv-deleted",
        userId: "u-1",
        title: "已删除的对话",
        historyEnabled: true,
        deletedAt: 6000,
        createdAt: 1000,
        updatedAt: 8000,
    },
];

Deno.test("evaluateArithmetic: handles basic operations, precedence, parentheses, unary signs and decimals", () => {
    assertEquals(evaluateArithmetic("1 + 2")?.formatted, "3");
    assertEquals(evaluateArithmetic("2 + 3 * 4")?.formatted, "14");
    assertEquals(evaluateArithmetic("(2 + 3) * 4")?.formatted, "20");
    assertEquals(evaluateArithmetic("10 / 4")?.formatted, "2.5");
    assertEquals(evaluateArithmetic("0.1 + 0.2")?.formatted, "0.3");
    assertEquals(evaluateArithmetic(".5 * 4")?.formatted, "2");
    assertEquals(evaluateArithmetic("-3 + 5")?.formatted, "2");
    assertEquals(evaluateArithmetic("-(2 + 3) * 2")?.formatted, "-10");
    assertEquals(evaluateArithmetic("+1.5 + +2.5")?.formatted, "4");
    assertEquals(evaluateArithmetic("((1 + 2) * (3 + 4)) / 7")?.formatted, "3");
    assertEquals(evaluateArithmetic("0 * -5")?.formatted, "0");
    assertEquals(evaluateArithmetic("  12.5 - 2.5  ")?.formatted, "10");
});

Deno.test("evaluateArithmetic: rejects non-expressions, division by zero, syntax errors, and injection attempts", () => {
    const rejected = [
        "",
        "   ",
        "42",
        "-42",
        "(42)",
        "1 / 0",
        "5 / (2 - 2)",
        "1 +",
        "* 2",
        "(1 + 2",
        "1 + 2)",
        "1 + ()",
        "1..2 + 3",
        "1 + 2 + alert(1)",
        "1 + constructor",
        "Math.sqrt(9)",
        "2 ** 3",
        "10 % 3",
        "(".repeat(40) + "1+1" + ")".repeat(40),
        "1+".repeat(150) + "1",
    ];
    for (const input of rejected) {
        assertEquals(
            evaluateArithmetic(input),
            null,
            `should reject: ${input}`,
        );
    }
});

Deno.test("buildCommandPaletteGroups: guest never sees personal results, conversations, or account windows/commands", () => {
    const groups = buildCommandPaletteGroups({
        query: "",
        signedIn: false,
        aiAvailable: false,
        documents: SAMPLE_DOCS,
        apps: SAMPLE_APPS,
        conversations: SAMPLE_CONVERSATIONS,
    });

    const groupIds = groups.map((g) => g.id);
    assertEquals(groupIds.includes("document"), false);
    assertEquals(groupIds.includes("app"), false);
    assertEquals(groupIds.includes("conversation"), false);

    const windowGroup = groups.find((g) => g.id === "window");
    assertEquals(
        windowGroup?.items.map((item) =>
            item.kind === "window" ? item.windowId : ""
        ),
        ["home", "settings"],
    );

    const commandGroup = groups.find((g) => g.id === "command");
    const commandIds = (commandGroup?.items ?? []).map((item) =>
        item.kind === "command" ? item.command.id : ""
    );
    assertEquals(commandIds.includes("notes"), false);
    assertEquals(commandIds.includes("apps"), false);
    assertEquals(commandIds.includes("trash"), false);
    assertEquals(commandIds.includes("ai"), false);
    assertEquals(commandIds.includes("theme-dark"), true);
    assertEquals(commandIds.includes("settings"), true);
});

Deno.test("buildCommandPaletteGroups: signed-in empty query shows windows, recent non-deleted conversations sorted by recency, and commands", () => {
    const groups = buildCommandPaletteGroups({
        query: "",
        signedIn: true,
        aiAvailable: true,
        documents: SAMPLE_DOCS,
        apps: SAMPLE_APPS,
        conversations: SAMPLE_CONVERSATIONS,
        windows: [
            { id: "notes", status: "visible" },
            { id: "ai", status: "minimized" },
        ],
        activeWindowId: "notes",
        isHomeActive: false,
    });

    assertEquals(
        groups.map((g) => g.id),
        ["window", "conversation", "command"],
    );

    const convGroup = groups.find((g) => g.id === "conversation");
    assertEquals(
        convGroup?.items.map((item) =>
            item.kind === "conversation" ? item.conversation.id : ""
        ),
        ["conv-2", "conv-1"],
    );

    const windowGroup = groups.find((g) => g.id === "window");
    const notesWin = windowGroup?.items.find((item) =>
        item.kind === "window" && item.windowId === "notes"
    );
    const aiWin = windowGroup?.items.find((item) =>
        item.kind === "window" && item.windowId === "ai"
    );
    assertEquals(
        notesWin?.kind === "window" ? notesWin.statusLabel : null,
        "当前",
    );
    assertEquals(
        aiWin?.kind === "window" ? aiWin.statusLabel : null,
        "已最小化",
    );
});

Deno.test("buildCommandPaletteGroups: arithmetic query places calculator first and filters other groups", () => {
    const groups = buildCommandPaletteGroups({
        query: "(12 + 8) * 3",
        signedIn: true,
        aiAvailable: true,
        documents: [],
        apps: [],
        conversations: SAMPLE_CONVERSATIONS,
    });

    assertEquals(groups.length, 1);
    assertEquals(groups[0].id, "calculator");
    const first = groups[0].items[0];
    assertEquals(first.kind, "calculator");
    if (first.kind === "calculator") {
        assertEquals(first.result.formatted, "60");
    }
});

Deno.test("buildCommandPaletteGroups: text query returns documents, apps, matching conversations, windows, and commands", () => {
    const groups = buildCommandPaletteGroups({
        query: "rust",
        signedIn: true,
        aiAvailable: false,
        documents: SAMPLE_DOCS,
        apps: SAMPLE_APPS,
        conversations: SAMPLE_CONVERSATIONS,
    });

    assertEquals(
        groups.map((g) => g.id),
        ["document", "app", "conversation"],
    );
    const convGroup = groups.find((g) => g.id === "conversation");
    assertEquals(convGroup?.items.length, 1);
    assertEquals(
        convGroup?.items[0].kind === "conversation"
            ? convGroup.items[0].conversation.id
            : "",
        "conv-1",
    );
});

Deno.test("buildCommandPaletteGroups: slash and keyword queries match SEARCH_QUICK_COMMANDS and hide /ai when unavailable", () => {
    const darkBySlash = buildCommandPaletteGroups({
        query: "/dark",
        signedIn: true,
        aiAvailable: false,
        documents: [],
        apps: [],
        conversations: [],
    });
    const darkCmds = darkBySlash.find((g) => g.id === "command")?.items ?? [];
    assertEquals(
        darkCmds.map((i) => i.kind === "command" ? i.command.id : ""),
        ["theme-dark"],
    );

    const byChinese = buildCommandPaletteGroups({
        query: "壁纸",
        signedIn: true,
        aiAvailable: false,
        documents: [],
        apps: [],
        conversations: [],
    });
    const wallpaperCmds = byChinese.find((g) => g.id === "command")?.items ??
        [];
    assertEquals(
        wallpaperCmds.map((i) => i.kind === "command" ? i.command.id : ""),
        ["wallpaper"],
    );

    const aiHidden = buildCommandPaletteGroups({
        query: "/ai",
        signedIn: true,
        aiAvailable: false,
        documents: [],
        apps: [],
        conversations: [],
    });
    assertEquals(aiHidden.find((g) => g.id === "command"), undefined);
});

Deno.test("keyboard navigation helpers cycle cleanly and recover selection on list updates", () => {
    const groups = buildCommandPaletteGroups({
        query: "",
        signedIn: false,
        aiAvailable: false,
        documents: [],
        apps: [],
        conversations: [],
    });
    const items = flattenPaletteGroups(groups);
    const firstId = paletteItemId(items[0]);
    const secondId = paletteItemId(items[1]);
    const lastId = paletteItemId(items[items.length - 1]);

    assertEquals(movePaletteSelection([], null, "next"), null);
    assertEquals(movePaletteSelection(items, null, "next"), firstId);
    assertEquals(movePaletteSelection(items, null, "prev"), lastId);
    assertEquals(movePaletteSelection(items, firstId, "next"), secondId);
    assertEquals(movePaletteSelection(items, firstId, "prev"), lastId);
    assertEquals(movePaletteSelection(items, lastId, "next"), firstId);

    assertEquals(resolvePaletteSelection([], firstId), null);
    assertEquals(resolvePaletteSelection(items, secondId), secondId);
    assertEquals(resolvePaletteSelection(items, "missing-id"), firstId);
});
