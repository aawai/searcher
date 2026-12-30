import { test } from "vitest";
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { EscapeLayerProvider } from "../../components/ui/escape-layer-stack.tsx";
import { makeDocumentDto } from "../../testing/helpers.ts";
import { withMounted } from "../../testing/react.ts";
import { createDocumentSession } from "./document-session.ts";
import { DocumentHistoryDialog } from "./DocumentHistoryDialog.tsx";

test("history fetches only selected versions, reuses both sides and cancels permanent cleanup", () =>
    withMounted(async ({ env, render, actFlush }) => {
        const current = makeDocumentDto({
            id: "history",
            title: "Today",
            body: "current",
            version: 4,
        });
        const versions = [3, 2, 1].map((version) => ({
            documentId: current.id,
            id: `v${version}`,
            version,
            source: "ai",
            reason: "manual",
            createdAt: 1000,
            protected: version === 2,
        }));
        const requests: string[] = [];
        const session = createDocumentSession({
            userId: "u",
            documentId: current.id,
            request: async <T,>(url: string) => {
                const path = url.slice(
                    "/api/documents/history/versions".length,
                );
                requests.push(path);
                if (!path) return versions as T;
                if (path === "/2/cleanup-preview")
                    return {
                        version: 4,
                        targetVersion: 2,
                        protected: true,
                        historyBytes: 25,
                        releaseBytes: 10,
                        files: [
                            {
                                assetId: "a",
                                originalName: "report.txt",
                                byteSize: 10,
                            },
                        ],
                    } as T;
                const row = versions.find((v) => path === `/${v.version}`);
                assert(row);
                return {
                    ...row,
                    title: `Title${row.version}`,
                    body: `Content${row.version}`,
                } as T;
            },
        });
        await render(
            <EscapeLayerProvider>
                <DocumentHistoryDialog
                    session={session}
                    userId="u"
                    current={current}
                    revision={0}
                    onOpenChange={() => {}}
                />
            </EscapeLayerProvider>,
        );
        const body = env.document.body;
        const click = (label: string) =>
            actFlush(() => {
                const button = Array.from(body.querySelectorAll("button")).find(
                    (b) => b.textContent?.startsWith(label),
                );
                assert(button, label);
                button.click();
            });
        assertEquals(requests, [""]);
        await click("#2");
        assertStringIncludes(body.textContent ?? "", "Content2");
        await click("与另一份历史比较");
        await click("#1");
        assertStringIncludes(body.textContent ?? "", "Title1");
        assertStringIncludes(body.textContent ?? "", "Content2");
        await click("交换版本");
        await click("与当前版本比较");
        assertEquals(requests, ["", "/2", "/1"]);
        await click("占用与清理");
        assertStringIncludes(body.textContent ?? "", "report.txt");
        assertStringIncludes(body.textContent ?? "", "保护点");
        await click("取消");
        assertEquals(requests, ["", "/2", "/1", "/2/cleanup-preview"]);
    }));

test("switching history sessions discards selected text and pending detail", () =>
    withMounted(async ({ env, render, actFlush }) => {
        const current = makeDocumentDto({ id: "history", version: 4 });
        const pending = Promise.withResolvers<never>();
        const rows = [3, 2].map((version) => ({
            id: String(version), documentId: current.id, version,
            source: "ai", reason: "manual", createdAt: 1000, protected: false,
        }));
        const previous = createDocumentSession({
            userId: "u",
            documentId: current.id,
            request: async <T,>(url: string) => {
                if (url.endsWith("/2")) return pending.promise;
                if (url.endsWith("/3")) return { ...rows[0], body: "旧版本甲", title: "old" } as T;
                return rows as T;
            },
        });
        const active = createDocumentSession({
            userId: "u", documentId: current.id, request: async <T,>() => [] as T,
        });
        const show = (session: typeof active) => render(
            <EscapeLayerProvider>
                <DocumentHistoryDialog session={session} userId="u" current={current}
                    revision={0} onOpenChange={() => {}} />
            </EscapeLayerProvider>,
        );
        await show(previous);
        const body = env.document.body;
        for (const version of [3, 2]) {
            const button = Array.from(body.querySelectorAll("button")).find(
                (node) => node.textContent?.startsWith("#" + version),
            );
            assert(button);
            await actFlush(() => button.click());
            assertStringIncludes(body.textContent ?? "", version === 3 ? "旧版本甲" : "正在读取 #2");
        }
        await show(active);
        await actFlush(() => pending.reject(new Error("old failure")));
        const text = body.textContent ?? "";
        assertStringIncludes(text, "暂无版本");
        assert(!/旧版本甲|old failure|正在读取 #2/.test(text));
    }));

test("a late version list failure cannot replace the active session's history", () =>
    withMounted(async ({ env, render, actFlush }) => {
        const current = makeDocumentDto({ id: "history", version: 4 });
        let rejectList!: (error: Error) => void;
        const previous = createDocumentSession({
            userId: "u",
            documentId: current.id,
            request: <T,>() => new Promise<T>((_, reject) => { rejectList = reject; }),
        });
        const active = createDocumentSession({
            userId: "u",
            documentId: current.id,
            request: async <T,>() => [{
                documentId: current.id,
                id: "v3",
                version: 3,
                source: "ai",
                reason: "manual",
                createdAt: 1000,
                protected: false,
            }] as T,
        });
        const show = (session: typeof active) => render(
            <EscapeLayerProvider>
                <DocumentHistoryDialog
                    session={session}
                    userId="u"
                    current={current}
                    revision={0}
                    onOpenChange={() => {}}
                />
            </EscapeLayerProvider>,
        );
        await show(previous);
        await show(active);
        await actFlush(() => rejectList(new Error("obsolete history failure")));
        const text = env.document.body.textContent ?? "";
        assertStringIncludes(text, "#3");
        assert(!text.includes("obsolete history failure"));
    }));
