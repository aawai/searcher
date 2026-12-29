import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { setupMockIndexedDB } from "../../lib/test-mock-idb.ts";
import { deleteLocal, getLocal, setLocal } from "../../lib/local.ts";
import {
    cleanupLegacyNoteDrafts,
    clearDocumentDrafts,
    prepareDraftCleanup,
    clearRestrictedDraft,
    watchDraftAccount,
    discardNewDraft,
    listNewDrafts,
    newDraftKey,
    hasUnsyncedDocumentDrafts,
} from "./local-drafts.ts";

const USER = "draft-user";
const OTHER_USER = "draft-other-user";

function documentDraft(userId: string, version = 2) {
    return { userId, title: "标题", body: "正文", version, updatedAt: 1 };
}

test("documents/local-drafts: upgrade cleanup removes old sticky drafts without reading them or touching document drafts", async () => {
    const originalIndexedDB =
        (globalThis as unknown as { indexedDB?: unknown }).indexedDB;
    const { clearMockIndexedDBGets, readMockIndexedDBGets } =
        setupMockIndexedDB();
    const legacyKeys = [`note:draft:${USER}:a`, "note:draft:legacy-id"];
    const documentKey = `text:document:draft:${USER}:doc-1`;
    try {
        for (const key of legacyKeys) await setLocal(key, { body: "旧便签" });
        await setLocal(documentKey, documentDraft(USER));
        clearMockIndexedDBGets();

        await cleanupLegacyNoteDrafts();

        assertEquals(readMockIndexedDBGets(), []);
        for (const key of legacyKeys) {
            assertEquals(await getLocal(key), undefined);
        }
        assertEquals(await getLocal(documentKey), documentDraft(USER));
    } finally {
        await deleteLocal(documentKey);
        for (const key of legacyKeys) await deleteLocal(key);
        (globalThis as unknown as { indexedDB?: unknown }).indexedDB =
            originalIndexedDB;
    }
});

test("Draft discovery and discard only affect the selected account and revision", async () => {
    const originalIndexedDB = globalThis.indexedDB;
    setupMockIndexedDB();
    const key = newDraftKey(USER, "new-1");
    const other = newDraftKey(OTHER_USER, "new-1");
    const draft = {
        ...documentDraft(USER),
        documentId: "",
        draftId: "new-1",
        writer: "window-A",
        revision: 1,
        target: { notebookId: "travel", isHomeFixed: false },
    };
    try {
        await setLocal(other, { ...draft, userId: OTHER_USER });
        await setLocal(key, draft);
        const [selected] = await listNewDrafts(USER);
        assertEquals(selected.target?.notebookId, "travel");
        await setLocal(key, { ...draft, body: "later", revision: 2 });
        await discardNewDraft(selected);
        assertEquals((await listNewDrafts(USER))[0].body, "later");
        await discardNewDraft((await listNewDrafts(USER))[0]);
        assertEquals(await listNewDrafts(USER), []);
        await setLocal(`capture:${USER}:pending`, { body: "未同步快记" });
        assertEquals(await hasUnsyncedDocumentDrafts(USER, () => true), true);
        await setLocal(key, draft);
        await clearDocumentDrafts(await prepareDraftCleanup(USER));
        assertEquals(await hasUnsyncedDocumentDrafts(USER, () => true), false);
        assertEquals((await listNewDrafts(OTHER_USER))[0].body, "正文");
    } finally {
        await deleteLocal(key);
        await deleteLocal(other);
        await deleteLocal(`capture:${USER}:pending`);
        globalThis.indexedDB = originalIndexedDB;
    }
});

test("restricted cleanup revokes only the matching editor and never deletes a replacement operation", async () => {
    const original = globalThis.indexedDB;
    setupMockIndexedDB();
    const key = newDraftKey(USER, "restricted");
    const draft = {
        ...documentDraft(USER), draftId: "restricted", documentId: "",
        operation: { kind: "create", input: { requestId: "first" } },
        branches: [documentDraft(USER, 3)],
    };
    const revoked: string[] = [];
    const stop = watchDraftAccount(USER, () => revoked.push("active"), () => key);
    const other = watchDraftAccount(USER, () => revoked.push("other"), () => newDraftKey(USER, "other"));
    try {
        await setLocal(key, draft);
        await clearRestrictedDraft(USER, "restricted", "first");
        assertEquals(await getLocal(key), undefined);
        assertEquals(revoked, ["active"]);
        const next = { ...draft, operation: { kind: "create", input: { requestId: "second" } } };
        await setLocal(key, next);
        await clearRestrictedDraft(USER, "restricted", "first");
        assertEquals(await getLocal(key), next);
    } finally {
        stop();
        other();
        await deleteLocal(key);
        globalThis.indexedDB = original;
    }
});

test("documents/local-drafts: logout warns for every record it would remove, including unreadable drafts", async () => {
    const originalIndexedDB =
        (globalThis as unknown as { indexedDB?: unknown }).indexedDB;
    setupMockIndexedDB();
    const ownKey = `text:document:draft:${USER}:doc-1`;
    const otherKey = `text:document:draft:${OTHER_USER}:doc-1`;
    try {
        await setLocal(otherKey, documentDraft(OTHER_USER));
        assertEquals(await hasUnsyncedDocumentDrafts(USER, () => true), false);

        await setLocal(ownKey, { title: 3, body: "x", version: 1 });
        assertEquals(await hasUnsyncedDocumentDrafts(USER, () => true), true);
        await clearDocumentDrafts(await prepareDraftCleanup(USER));
        assertEquals(await getLocal(ownKey), undefined);
        assertEquals(await getLocal(otherKey), documentDraft(OTHER_USER));

        await setLocal(ownKey, documentDraft(USER));
        assertEquals(await hasUnsyncedDocumentDrafts(USER, () => true), true);
        assertEquals(await hasUnsyncedDocumentDrafts(USER, () => false), false);
    } finally {
        await deleteLocal(ownKey);
        await deleteLocal(otherKey);
        (globalThis as unknown as { indexedDB?: unknown }).indexedDB =
            originalIndexedDB;
    }
});
