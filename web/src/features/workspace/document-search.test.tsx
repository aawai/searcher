import { assert, assertEquals } from "@std/assert";
import { test } from "vitest";
import { DocumentVisit } from "../documents/document-navigation.tsx";
import { withMounted } from "../../testing/react.ts";
import {
    clearDocumentLocate,
    requestDocumentLocate,
    returnFromDocumentLocate,
    useDocumentLocate,
} from "../documents/document-locate.ts";

test("a late cancellation and another account cannot consume the current result", () =>
    withMounted(async ({ render, host, actFlush }) => {
        const visits: string[] = [];
        function View({ user }: { user: string }) {
            return <span>{useDocumentLocate(user, "doc")?.query}</span>;
        }
        requestDocumentLocate(
            "a",
            "doc",
            { query: "旧", version: 1, nonce: "first", origin: "home" },
            () => visits.push("home"),
        );
        await render(<View user="a" />);
        await actFlush(() => {
            requestDocumentLocate(
                "a",
                "doc",
                { query: "新", version: 2, nonce: "second", origin: "palette" },
                () => visits.push("palette"),
            );
            clearDocumentLocate("a", "doc", "first");
            returnFromDocumentLocate("b", "doc");
        });
        assertEquals(host.textContent, "新");
        await render(<View user="b" />);
        assertEquals(host.textContent, "");
        returnFromDocumentLocate("a", "doc");
        returnFromDocumentLocate("a", "doc");
        assertEquals(visits, ["palette"]);
    }));

test("back restores each search source and consumes only that visit's return action", () =>
    withMounted(async ({ render, host, actFlush }) => {
        const a = { id: "a" },
            b = { id: "b" };
        const calls: string[] = [];
        function View({ id }: { id: string }) {
            const locate = useDocumentLocate("u", id);
            return (
                <span>
                    {locate?.origin}:{locate?.query}
                </span>
            );
        }
        const open = (visit: { id: string }) =>
            render(
                <DocumentVisit.Provider value={visit}>
                    <View id={visit.id} />
                </DocumentVisit.Provider>,
            );
        requestDocumentLocate(
            "u",
            "a",
            { query: "甲", version: 1, nonce: "1", origin: "sidebar" },
            () => calls.push("a"),
        );
        await open(a);
        requestDocumentLocate(
            "u",
            "b",
            { query: "乙", version: 2, nonce: "2", origin: "home" },
            () => calls.push("b"),
        );
        await open(b);
        await open(a);
        assertEquals(host.textContent, "sidebar:甲");
        await actFlush(() => returnFromDocumentLocate("u", "a"));
        await open(b);
        assertEquals(host.textContent, "home:乙");
        await actFlush(() => clearDocumentLocate("u", "b", "2"));
        await open(a);
        assertEquals(host.textContent, ":");
        await open(b);
        assertEquals(host.textContent, ":");
        assertEquals(calls, ["a"]);
    }));

test("favorite search can be widened without losing the typed literal", () =>
    withMounted(async ({ render, mustQuery, actFlush }) => {
        // UI SDK captures browser availability at import; install the mounted DOM first.
        const { createAgent } = await import("@ui-sdk/react/agent");
        const { EscapeLayerProvider } =
            await import("../../components/ui/escape-layer-stack.tsx");
        const { DocumentSearchScope, searchParams, useSidebarSearch } =
            await import("./DocumentSearchScope.tsx");
        const agent = createAgent();
        let params = new URLSearchParams();
        function Scope() {
            const search = useSidebarSearch({ type: "favorite" });
            params = new URLSearchParams(
                searchParams(search.filters, "(a+b) 违约金"),
            );
            return (
                <DocumentSearchScope search={search} notebooks={[]} tags={[]} />
            );
        }
        await render(
            <EscapeLayerProvider>
                <Scope />
            </EscapeLayerProvider>,
        );
        const labels = agent.snapshot().map((entry) => entry.label);
        for (const name of ["搜索视图", "搜索文件夹", "搜索标签", "结果排序"]) {
            assert(labels.includes(name), `${name}: ${labels}`);
        }
        assertEquals(params.get("favorite"), "1");
        await actFlush(() =>
            mustQuery<HTMLButtonElement>('[aria-label="仅收藏"]').click(),
        );
        assertEquals(params.has("favorite"), false);
        assertEquals(params.get("q"), "(a+b) 违约金");
    }));
