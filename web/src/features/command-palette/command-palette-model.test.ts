import { test } from "vitest";
import { assertEquals } from "@std/assert";
import type { DocumentSummaryDto } from "@shared/documents.ts";
import type { PersonalSearchAppDto } from "@shared/personal-search.ts";
import type { AiConversationDto } from "../ask/types.ts";
import { makeDocumentDto } from "../../testing/helpers.ts";
import {
    buildCommandPaletteGroups,
    evaluateArithmetic,
    flattenPaletteGroups,
    movePaletteSelection,
    paletteItemId,
    resolvePaletteSelection,
} from "./command-palette-model.ts";

const makeSummary = (
    overrides: Partial<DocumentSummaryDto>,
): DocumentSummaryDto => {
    const { body: _b, version: _v, ...rest } = makeDocumentDto(overrides);
    return rest;
};

const SAMPLE_DOCS: DocumentSummaryDto[] = [
    makeSummary({
        id: "doc-1",
        title: "设计规范",
        displayTitle: "设计规范",
        snippet: "配色与排版规则",
        isHomeFixed: true,
        updatedAt: 2000,
    }),
    makeSummary({
        id: "doc-2",
        title: "周报",
        displayTitle: "周报",
        snippet: "本周进展",
        notebookId: "nb-1",
        notebookName: "工作",
        isFavorite: true,
        homeSortOrder: 1,
        updatedAt: 3000,
    }),
];

const SAMPLE_APPS: PersonalSearchAppDto[] = [{
    id: "app-1",
    name: "GitHub",
    url: "https://github.com",
    groupId: null,
    iconAssetId: null,
    iconSource: "default",
    openMode: "new_tab",
}];

const conv = (
    id: string,
    title: string,
    updatedAt: number,
    deletedAt?: number,
): AiConversationDto => ({
    id,
    userId: "u-1",
    title,
    historyEnabled: true,
    createdAt: 1000,
    updatedAt,
    ...(deletedAt !== undefined ? { deletedAt } : {}),
});

const SAMPLE_CONVERSATIONS = [
    conv("conv-1", "Rust 异步编程讨论", 5000),
    conv("conv-2", "周末旅行计划", 7000),
    conv("conv-deleted", "已删除的对话", 8000, 6000),
];

const buildGroups = (
    overrides: Partial<Parameters<typeof buildCommandPaletteGroups>[0]> = {},
) => buildCommandPaletteGroups({
    query: "",
    signedIn: true,
    aiAvailable: false,
    documents: [],
    apps: [],
    conversations: [],
    ...overrides,
});

test("evaluateArithmetic: evaluates valid expressions and rejects invalid or unsafe input", () => {
    const valid: Array<[string, string]> = [
        ["1 + 2", "3"],
        ["2 + 3 * 4", "14"],
        ["(2 + 3) * 4", "20"],
        ["10 / 4", "2.5"],
        ["0.1 + 0.2", "0.3"],
        [".5 * 4", "2"],
        ["-3 + 5", "2"],
        ["-(2 + 3) * 2", "-10"],
        ["+1.5 + +2.5", "4"],
        ["((1 + 2) * (3 + 4)) / 7", "3"],
        ["0 * -5", "0"],
        ["  12.5 - 2.5  ", "10"],
    ];
    for (const [expr, expected] of valid) {
        assertEquals(evaluateArithmetic(expr)?.formatted, expected);
    }

    for (
        const input of [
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
        ]
    ) {
        assertEquals(
            evaluateArithmetic(input),
            null,
            `should reject: ${input}`,
        );
    }
});

test("buildCommandPaletteGroups: guest isolation, signed-in ordering, calculator, text and slash queries", () => {
    const allPersonal = {
        documents: SAMPLE_DOCS,
        apps: SAMPLE_APPS,
        conversations: SAMPLE_CONVERSATIONS,
    };

    const guestGroups = buildGroups({ signedIn: false, ...allPersonal });
    assertEquals(
        ["document", "app", "conversation"].some((id) =>
            guestGroups.some((g) => g.id === id)
        ),
        false,
    );
    assertEquals(
        guestGroups.find((g) => g.id === "window")?.items.map((i) =>
            i.kind === "window" ? i.windowId : ""
        ),
        ["home", "settings"],
    );
    const guestCmdIds =
        (guestGroups.find((g) => g.id === "command")?.items ?? []).map((i) =>
            i.kind === "command" ? i.command.id : ""
        );
    for (const absent of ["notes", "apps", "trash", "ai", "settings"]) {
        assertEquals(guestCmdIds.includes(absent), false);
    }
    assertEquals(
        [
            guestCmdIds.includes("theme-dark"),
            guestCmdIds.includes("wallpaper"),
            guestCmdIds.includes("shortcuts"),
        ],
        [true, true, true],
    );

    const signedInGroups = buildGroups({
        aiAvailable: true,
        ...allPersonal,
        windows: [
            { id: "notes", status: "visible" },
            { id: "ai", status: "minimized" },
        ],
        activeWindowId: "notes",
        isHomeActive: false,
    });
    assertEquals(signedInGroups.map((g) => g.id), [
        "window",
        "conversation",
        "command",
    ]);
    const signedInEmptyCmdIds =
        (signedInGroups.find((g) => g.id === "command")?.items ?? []).map((i) =>
            i.kind === "command" ? i.command.id : ""
        );
    for (const duplicate of ["notes", "apps", "ai", "settings", "trash"]) {
        assertEquals(signedInEmptyCmdIds.includes(duplicate), false);
    }
    assertEquals(
        [
            signedInEmptyCmdIds.includes("google"),
            signedInEmptyCmdIds.includes("theme-dark"),
            signedInEmptyCmdIds.includes("wallpaper"),
            signedInEmptyCmdIds.includes("shortcuts"),
        ],
        [true, true, true, true],
    );
    assertEquals(
        signedInGroups.find((g) => g.id === "conversation")?.items.map((i) =>
            i.kind === "conversation" ? i.conversation.id : ""
        ),
        ["conv-2", "conv-1"],
    );
    const winStatus = (id: string) => {
        const match = signedInGroups.find((g) => g.id === "window")?.items
            .find((i) => i.kind === "window" && i.windowId === id);
        return match?.kind === "window" ? match.statusLabel : null;
    };
    assertEquals([winStatus("notes"), winStatus("ai")], ["当前", "已最小化"]);

    const calcGroups = buildGroups({
        query: "(12 + 8) * 3",
        aiAvailable: true,
        conversations: SAMPLE_CONVERSATIONS,
    });
    assertEquals(calcGroups.map((g) => g.id), ["calculator"]);
    const calcItem = calcGroups[0].items[0];
    assertEquals(
        calcItem.kind === "calculator" && calcItem.result.formatted,
        "60",
    );

    const textGroups = buildGroups({ query: "rust", ...allPersonal });
    assertEquals(textGroups.map((g) => g.id), [
        "document",
        "app",
        "conversation",
    ]);
    assertEquals(
        textGroups.find((g) => g.id === "conversation")?.items.map((i) =>
            i.kind === "conversation" ? i.conversation.id : ""
        ),
        ["conv-1"],
    );

    const cmdIdsFor = (
        query: string,
        extra: Partial<Parameters<typeof buildCommandPaletteGroups>[0]> = {},
    ) => (buildGroups({ query, ...extra }).find((g) => g.id === "command")
        ?.items ?? []).map((i) => i.kind === "command" ? i.command.id : "");
    assertEquals(cmdIdsFor("/dark"), ["theme-dark"]);
    assertEquals(cmdIdsFor("壁纸"), ["wallpaper"]);
    assertEquals(cmdIdsFor("/notes"), ["notes"]);

    // Snippets split into their own top group ahead of regular documents.
    const snippetDoc = {
        ...SAMPLE_DOCS[0],
        id: "snip-1",
        title: "隧道转发",
        displayTitle: "隧道转发",
        kind: "snippet" as const,
        primaryCommand: "# prod\nssh -N -L 8080:localhost:8080 prod",
        primaryCommandLang: "sh",
    };
    const snippetGroups = buildGroups({
        query: "ssh",
        documents: [snippetDoc, SAMPLE_DOCS[0]],
    });
    assertEquals(snippetGroups.map((g) => g.id), ["snippet", "document"]);
    assertEquals(snippetGroups[0].label, "片段");
    assertEquals(snippetGroups[1].label, "文档");
    assertEquals(
        snippetGroups[0].items[0].kind === "snippet"
            ? snippetGroups[0].items[0].preview
            : null,
        "ssh -N -L 8080:localhost:8080 prod",
    );
    assertEquals(cmdIdsFor("/apps"), ["apps"]);
    assertEquals(cmdIdsFor("/settings"), ["settings"]);
    assertEquals(cmdIdsFor("/trash"), ["trash"]);
    assertEquals(cmdIdsFor("/ai", { aiAvailable: true }), ["ai"]);
    assertEquals(
        buildGroups({ query: "/ai" }).find((g) => g.id === "command"),
        undefined,
    );
});

test("keyboard navigation helpers cycle cleanly and recover selection on list updates", () => {
    const items = flattenPaletteGroups(buildGroups({ signedIn: false }));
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
