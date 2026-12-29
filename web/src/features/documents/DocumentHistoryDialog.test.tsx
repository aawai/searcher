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
