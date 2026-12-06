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

Deno.test("query resolution: empty, prefixes, commands and plain text", () => {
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

Deno.test("groups ordering, access isolation, folders/apps ordering, web dedupe, and engine prefix", () => {
    const webOnline = [{ text: "灵感网页" }];
    assertEquals(
        groupIds("灵感", { history: ["灵感历史"], online: webOnline }),
        [
            "ai",
            "mine",
            "apps",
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
        ["mine", "apps", "web"],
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

Deno.test("defaultSubmitAction: default-engine search, explicit prefixes, and /ai availability", () => {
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

Deno.test("selected item actions and unique omniboxItemKey", () => {
    const search = resolve("灵感");
    const items = flattenOmniboxGroups(
        buildOmniboxGroups(
            search,
            data({ history: ["灵感历史"], online: [{ text: "灵感网页" }] }),
        ),
    );
    assertEquals(items.map((item) => itemAction(item, search, true)), [
        { type: "ask-ai", text: "灵感" },
        { type: "open-document", id: "d1" },
        { type: "open-document", id: "d2" },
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
    assertEquals([new Set(keys).size, keys[0]], [keys.length, "ai"]);
});
