import { expect, test } from "vitest";
import { makeDocumentDto } from "../../testing/helpers.ts";
import { withMounted } from "../../testing/react.ts";
import { useDocumentFind } from "./DocumentFind.tsx";
import { requestDocumentLocate, useDocumentLocate } from "./document-locate.ts";
import { DocumentVisit } from "./document-navigation.tsx";
import { createDocumentSession } from "./document-session.ts";

test.each(["locked", "failed"])("%s result keeps only the query and a single-use return action", (status) =>
    withMounted(async ({ render, host, mustQuery, actFlush }) => {
        const userId = "restricted-reader";
        const visit = { id: "restricted" };
        const session = createDocumentSession({ userId });
        let returned = 0;
        requestDocumentLocate(userId, visit.id, {
            origin: "palette", nonce: status, query: "甲", version: 8, bodyTerms: ["乙"],
        }, () => returned++);
        function View({ ready }: { ready: boolean }) {
            const locating = useDocumentLocate(userId, visit.id);
            const find = useDocumentFind({
                session, userId, documentId: visit.id, locating, ready,
                snapshot: {
                    ...session.getSnapshot(), loading: false,
                    document: ready ? makeDocumentDto() : status === "locked"
                        ? makeDocumentDto({ locked: true, isLocked: true }) : null,
                    error: !ready && status === "failed" ? "打开失败" : null,
                },
                readOnly: true, editorReady: 0, inactive: false, mode: "source",
                onMode: () => {}, editor: { current: null }, textarea: { current: null }, area: { current: null },
            });
            return ready ? find.panel : find.returnAction;
        }
        const show = (ready: boolean) => render(
            <DocumentVisit.Provider value={visit}><View ready={ready} /></DocumentVisit.Provider>,
        );
        try {
            session.edit({ body: "甲乙甲" });
            await show(false);
            expect(host.textContent).toBe("返回搜索结果");
            if (status === "locked") {
                await show(true);
                expect(mustQuery("output").textContent).toBe("1 / 2");
            }
            await actFlush(() => mustQuery<HTMLButtonElement>('[data-notes-action="return-search"]').click());
            expect(returned).toBe(1);
            await show(false);
            expect(host.textContent).toBe("");
        } finally {
            await session.destroy();
        }
    }));

test("B07: Escape closes inherited find state immediately; revisiting a result preserves the hit and return action", () =>
    withMounted(async ({ render, host, actFlush, mustQuery, keyDown }) => {
        const userId = "visit-reader";
        const visit = { id: "a" };
        const session = createDocumentSession({ userId });
        session.edit({ body: "甲乙甲" });
        function View() {
            const locating = useDocumentLocate(userId, visit.id);
            const find = useDocumentFind({
                session,
                snapshot: session.getSnapshot(),
                userId,
                documentId: visit.id,
                locating,
                readOnly: true,
                editorReady: 0,
                ready: true,
                inactive: false,
                mode: "source",
                onMode: () => {},
                editor: { current: null },
                textarea: { current: null },
                area: { current: null },
            });
            return (
                <>
                    <button type="button" onClick={find.toggle}>
                        查找
                    </button>
                    {find.panel}
                </>
            );
        }
        const open = () =>
            render(
                <DocumentVisit.Provider value={visit}>
                    <View />
                </DocumentVisit.Provider>,
            );
        const revisit = async () => {
            await render(null);
            await open();
        };
        try {
            await open();
            await actFlush(() =>
                mustQuery<HTMLButtonElement>("button").click(),
            );
            await revisit();
            await actFlush(() => {
                keyDown(mustQuery("input"), "Escape");
            });
            expect(host.querySelector("input")).toBeNull();
            let returned = 0;
            await actFlush(() =>
                requestDocumentLocate(
                    userId,
                    visit.id,
                    {
                        origin: "home",
                        nonce: "first",
                        version: 1,
                        query: "甲",
                    },
                    () => returned++,
                ),
            );
            await actFlush(() =>
                mustQuery<HTMLButtonElement>('[aria-label="下一处"]').click(),
            );
            await revisit();
            expect(mustQuery("output").textContent).toBe("2 / 2");
            await actFlush(() => {
                keyDown(mustQuery("input"), "Escape");
            });
            expect(returned).toBe(1);
            await revisit();
            expect(host.querySelector("input")).toBeNull();
        } finally {
            await session.destroy();
        }
    }));
