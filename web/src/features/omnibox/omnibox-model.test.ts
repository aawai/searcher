import { test } from "vitest";
import { assertEquals } from "@std/assert";
import type { PersonalSearchDto } from "@shared/personal-search.ts";
import { makeDocumentDto } from "../../testing/helpers.ts";
import { SEARCH_QUICK_COMMANDS } from "../shortcuts/shortcut-catalog.ts";
import {
    buildOmniboxGroups,
    defaultSubmitAction,
    flattenOmniboxGroups,
    itemAction,
    type OmniboxData,
    omniboxItemKey,
    resolveOmniboxCaptureAction,
    resolveOmniboxQuery,
} from "./omnibox-model.ts";

const signedIn = { aiAvailable: true, signedIn: true };
const guest = { aiAvailable: false, signedIn: false };
const resolve = (raw: string, context = signedIn) =>
    resolveOmniboxQuery({ raw, engine: "bing", context });

const note = (id: string, displayTitle: string) => {
    const { body: _b, version: _v, ...rest } = makeDocumentDto({
        id,
        title: displayTitle,
        displayTitle,
        snippet: "",
        createdAt: 1,
        updatedAt: 1,
    });
    return rest;
};

const personal: PersonalSearchDto = {
    query: "灵感",
    documents: [note("d1", "灵感一"), note("d2", "灵感二")],
    apps: [{
        id: "a1",
        name: "灵感站",
        url: "https://ideas.example",
        groupId: null,
        iconAssetId: null,
        iconSource: "default",
        openMode: "global",
    }],
};

const data = (patch: Partial<OmniboxData> = {}): OmniboxData => ({
    aiAvailable: true,
    personalAllowed: true,
    personal,
    folders: [],
    libraryApps: [],
    history: [],
    online: [],
    ...patch,
});

const groupIds = (
    raw: string,
    patch: Partial<OmniboxData> = {},
    context = signedIn,
) => buildOmniboxGroups(
    resolve(raw, context),
    data({ aiAvailable: context.aiAvailable, ...patch }),
).map((g) => g.id);

test("query resolution: empty, prefixes, commands and plain text", () => {
    assertEquals(resolve("   "), { kind: "idle" });
    assertEquals(resolve("rust"), {
        kind: "search",
        text: "rust",
        engine: "bing",
        webOnly: false,
    });
    assertEquals(resolve("/g rust lang"), {
        kind: "search",
        text: "rust lang",
        engine: "google",
        webOnly: true,
    });
    assertEquals(resolve("/g "), { kind: "idle" });
    assertEquals(resolve("/ai hello"), { kind: "idle" });
    assertEquals(resolve("/dark foo").kind, "search");
    assertEquals(resolve("/zzz").kind, "search");
    const commands = resolve("/b");
    assertEquals(
        commands.kind === "commands" && commands.commands.map((c) => c.id),
        ["bing", "baidu"],
    );
});

test("groups ordering, access isolation, folders/apps ordering, web dedupe, and engine prefix", () => {
    const webOnline = [{ text: "灵感网页" }];
    assertEquals(
        groupIds("灵感", { history: ["灵感历史"], online: webOnline }),
        [
            "apps",
            "mine",
            "ai",
            "web",
        ],
    );
    assertEquals(groupIds("灵感", { personal: null }), ["ai"]);
    assertEquals(groupIds("/"), ["commands"]);
    assertEquals(
        groupIds("灵感", {
            personalAllowed: false,
            personal: null,
            online: webOnline,
        }, guest),
        ["web"],
    );
    assertEquals(
        groupIds("灵感", { aiAvailable: false, online: webOnline }, {
            aiAvailable: false,
            signedIn: true,
        }),
        ["apps", "mine", "web"],
    );
    assertEquals(
        groupIds("灵感", {
            personalAllowed: false,
            folders: [{ id: "f", name: "灵感夹" }],
            online: webOnline,
        }),
        ["ai", "web"],
    );
    assertEquals(
        groupIds("/g 灵感", {
            history: ["灵感记录"],
            online: [{ text: "灵感网" }],
        }),
        ["web"],
    );

    const guestIds = flattenOmniboxGroups(
        buildOmniboxGroups(
            resolve("/", guest),
            data({ aiAvailable: false, personalAllowed: false }),
        ),
    ).flatMap((i) => i.kind === "command" ? [i.command.id] : []);
    assertEquals(
        [
            guestIds.includes("ai"),
            guestIds.includes("trash"),
            guestIds.includes("theme-dark"),
        ],
        [false, false, true],
    );

    const groups = buildOmniboxGroups(
        resolve("灵感"),
        data({
            folders: [{ id: "f", name: "灵感夹" }, { id: "g", name: "x" }],
        }),
    );
    assertEquals(
        groups.find((g) => g.id === "mine")!.items.map((i) =>
            i.kind === "document" && i.document.id
        ),
        ["d1", "d2"],
    );
    assertEquals(
        groups.find((g) => g.id === "apps")!.items.map((i) => i.kind),
        ["folder", "app"],
    );

    const online = Array.from({ length: 8 }, (_, i) => ({ text: `rust ${i}` }));
    const web = buildOmniboxGroups(
        resolve("rust"),
        data({
            personal: null,
            history: ["rust a", "RUST B", "rust c", "rust d", "unrelated"],
            online: [{ text: "Rust A" }, ...online],
        }),
    ).find((g) => g.id === "web")!;
    assertEquals(web.items.map((i) => i.kind), [
        "history",
        "history",
        "history",
        "online",
        "online",
        "online",
    ]);
    assertEquals(
        web.items.map((i) => "text" in i ? i.text : ""),
        ["rust a", "RUST B", "rust c", "rust 0", "rust 1", "rust 2"],
    );
});

test("defaultSubmitAction: default-engine search, explicit prefixes, and /ai availability", () => {
    for (
        const raw of [
            "github",
            "https://example.com",
            "灵感",
            "/settings",
            "/dark",
            "/g",
            "/ai",
            "how to /g",
        ]
    ) {
        assertEquals(defaultSubmitAction(raw, false), {
            type: "search",
            text: raw,
            newTab: false,
        });
    }
    assertEquals(defaultSubmitAction("   ", false), null);
    assertEquals(defaultSubmitAction("  rust  ", true), {
        type: "search",
        text: "rust",
        newTab: true,
    });
    assertEquals(defaultSubmitAction("/g rust", false), {
        type: "search",
        text: "rust",
        engine: "google",
        newTab: false,
    });
    assertEquals(defaultSubmitAction("/AI  hi there", false, true), {
        type: "ask-ai",
        text: "hi there",
    });
    assertEquals(defaultSubmitAction("/AI  hi there", false, false), {
        type: "search",
        text: "/AI  hi there",
        newTab: false,
    });
});

test("selected item actions and unique omniboxItemKey", () => {
    const search = resolve("灵感");
    const items = flattenOmniboxGroups(
        buildOmniboxGroups(
            search,
            data({ history: ["灵感历史"], online: [{ text: "灵感网页" }] }),
        ),
    );
    assertEquals(items.map((item) => itemAction(item, search, true)), [
        {
            type: "open-app",
            app: {
                id: "a1",
                name: "灵感站",
                url: "https://ideas.example",
                openMode: "global",
                iconUrl: undefined,
                iconAssetId: null,
            },
        },
        { type: "open-document", id: "d1" },
        { type: "open-document", id: "d2" },
        { type: "ask-ai", text: "灵感" },
        { type: "search", text: "灵感历史", newTab: true },
        { type: "search", text: "灵感网页", newTab: true },
    ]);

    const prefixed = resolve("/g 灵感");
    const web = flattenOmniboxGroups(
        buildOmniboxGroups(prefixed, data({ history: ["灵感历史"] })),
    );
    assertEquals(itemAction(web[0], prefixed, false), {
        type: "search",
        text: "灵感历史",
        engine: "google",
        newTab: false,
    });

    const slash = resolve("/b");
    const commands = flattenOmniboxGroups(buildOmniboxGroups(slash, data()));
    assertEquals(itemAction(commands[0], slash, false), {
        type: "fill",
        text: "/b ",
    });

    const theme = resolve("/dark");
    const dark = flattenOmniboxGroups(buildOmniboxGroups(theme, data()))[0];
    assertEquals(dark.kind, "command");
    assertEquals(itemAction(dark, theme, false), {
        type: "command",
        command: SEARCH_QUICK_COMMANDS.find((c) => c.id === "theme-dark")!,
    });

    const keys = flattenOmniboxGroups(buildOmniboxGroups(
        search,
        data({
            folders: [{ id: "f", name: "灵感夹" }],
            history: ["灵感"],
            online: [{ text: "灵感网页" }],
        }),
    )).map(omniboxItemKey);
    assertEquals([new Set(keys).size, keys[0]], [keys.length, "folder:f"]);
});

test("omnibox calculator: evaluates arithmetic first for guests and signed-in users, skips webOnly and non-arithmetic", () => {
    const calcQuery = resolve("128*32");
    const groups = buildOmniboxGroups(
        calcQuery,
        data({ personal: null, online: [{ text: "128*32" }] }),
    );
    assertEquals(groups.map((g) => g.id), ["calculator", "ai", "web"]);
    const calcItem = groups[0].items[0];
    assertEquals(calcItem, {
        kind: "calculator",
        result: {
            expression: "128*32",
            value: 4096,
            formatted: "4096",
        },
    });
    assertEquals(itemAction(calcItem, calcQuery, false), {
        type: "copy-calculation",
        result: {
            expression: "128*32",
            value: 4096,
            formatted: "4096",
        },
    });

    const snippetQuery = resolve("ssh");
    const snippetGroups = buildOmniboxGroups(
        snippetQuery,
        data({
            personal: {
                query: "ssh",
                documents: [
                    {
                        id: "snip-1",
                        title: "隧道命令",
                        displayTitle: "隧道命令",
                        snippet: "",
                        kind: "snippet",
                        openTaskCount: 0,
                        totalTaskCount: 0,
                        primaryCommand: "ssh -L 8080:localhost:8080 host",
                        primaryCommandLang: "sh",
                        notebookId: null,
                        isFavorite: false,
                        isHomeFixed: false,
                        positionRevision: 1,
                        homeSortOrder: 0,
                        createdAt: 1,
                        updatedAt: 1,
                    },
                ],
                apps: [],
            },
        }),
    );
    assertEquals(snippetGroups.map((g) => g.id), ["snippets", "ai"]);
    assertEquals(snippetGroups[0].label, "片段");
    assertEquals(itemAction(snippetGroups[0].items[0], snippetQuery, false), {
        type: "copy-snippet",
        id: "snip-1",
        command: "ssh -L 8080:localhost:8080 host",
    });
    assertEquals(omniboxItemKey(calcItem), "calculator:128*32");

    // Guests also get local arithmetic calculation without personal/AI groups.
    const guestGroups = buildOmniboxGroups(
        resolve("(2 + 3) * 4", guest),
        data({ aiAvailable: false, personalAllowed: false, personal: null }),
    );
    assertEquals(guestGroups.map((g) => g.id), ["calculator"]);
    assertEquals(
        guestGroups[0].items[0].kind === "calculator" &&
            guestGroups[0].items[0].result.formatted,
        "20",
    );

    // Explicit engine prefix stays web-only; plain numbers never trigger calculator.
    assertEquals(
        groupIds("/g 128*32", { online: [{ text: "128*32" }] }),
        ["web"],
    );
    assertEquals(
        groupIds("42", { personal: null, online: [{ text: "42" }] }),
        ["ai", "web"],
    );
});

test("resolveOmniboxCaptureAction: shown only for signed-in non-empty non-command queries", () => {
    assertEquals(
        resolveOmniboxCaptureAction(resolve("买牛奶"), {
            signedIn: true,
            canCapture: true,
        }),
        { query: "买牛奶" },
    );
    assertEquals(
        resolveOmniboxCaptureAction(resolve("  128*32  "), {
            signedIn: true,
            canCapture: true,
        }),
        { query: "128*32" },
    );

    // Hidden for guests, missing handler, idle/blank, commands, and slash queries.
    assertEquals(
        resolveOmniboxCaptureAction(resolve("买牛奶", guest), {
            signedIn: false,
            canCapture: true,
        }),
        null,
    );
    assertEquals(
        resolveOmniboxCaptureAction(resolve("买牛奶"), {
            signedIn: true,
            canCapture: false,
        }),
        null,
    );
    for (
        const raw of [
            "",
            "   ",
            "/",
            "/g",
            "/dark",
            "/g rust",
            "/ai hi",
            "/zzz",
        ]
    ) {
        assertEquals(
            resolveOmniboxCaptureAction(resolve(raw), {
                signedIn: true,
                canCapture: true,
            }),
            null,
            `expected null capture action for ${JSON.stringify(raw)}`,
        );
    }
});
