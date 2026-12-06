import type { DatabaseStore } from "../../db/database.ts";
import { documentNotebooks, documents } from "../../db/schema.ts";
import type {
    DocumentDto,
    DocumentNotebookDto,
    DocumentPageDto,
} from "../../shared/documents.ts";
import {
    createTestApp,
    createTestClock,
    createTestStore,
    expectOk,
    insertTestUser,
} from "../../testing/helpers.ts";
import { DocumentNotebooksService } from "./notebooks.ts";
import { DocumentsService } from "./service.ts";

export type ListScope = NonNullable<
    NonNullable<Parameters<DocumentsService["list"]>[1]>["scope"]
>;

export async function seedUsers(
    store: DatabaseStore,
    userIds: readonly string[],
    now = 1000,
): Promise<void> {
    for (const id of userIds) {
        await insertTestUser(store, {
            id,
            username: id,
            displayName: `User ${id}`,
            createdAt: now,
            updatedAt: now,
        });
    }
}

export async function insertTestDoc(
    store: DatabaseStore,
    params: Partial<typeof documents.$inferInsert> & {
        id?: string;
        userId: string;
        body?: string;
    },
): Promise<string> {
    const id = params.id ?? crypto.randomUUID();
    const { body, ...rest } = params;
    await store.run((db) =>
        db.insert(documents).values({
            title: "Test Document",
            currentBody: body ?? "Initial document body",
            currentVersion: 1,
            deletedAt: null,
            createdAt: 1000,
            updatedAt: 1000,
            ...rest,
            id,
        })
    );
    return id;
}

export async function openDocsStore() {
    const store = await createTestStore();
    return { store, [Symbol.asyncDispose]: () => store.close() };
}

export async function openDocsService() {
    const store = await createTestStore();
    const clock = createTestClock(1_000_000);
    await seedUsers(store, ["user-1", "user-2"], 100);
    await store.run((db) =>
        db.insert(documentNotebooks).values([
            {
                id: "nb-u1-1",
                userId: "user-1",
                name: "Work Notebook",
                sortOrder: 0,
                createdAt: 100,
                updatedAt: 100,
            },
            {
                id: "nb-u2-1",
                userId: "user-2",
                name: "Private Notebook",
                sortOrder: 0,
                createdAt: 100,
                updatedAt: 100,
            },
        ])
    );
    const service = new DocumentsService(store, clock.now);
    return {
        store,
        service,
        now: clock.now,
        setTime: clock.set,
        advanceTime: clock.advance,
        listIds: async (scope: ListScope, userId = "user-1") =>
            (await service.list(userId, { scope })).items.map((i) => i.id),
        searchIds: async (q: string, userId = "user-1") =>
            (await service.search(userId, q)).items.map((i) => i.id),
        [Symbol.asyncDispose]: () => store.close(),
    };
}

export async function openNotebooksService() {
    const store = await createTestStore();
    const userA = "user_test_a";
    const userB = "user_test_b";
    const now = 1_700_000_000_000;
    await seedUsers(store, [userA, userB], now);
    const service = new DocumentNotebooksService(store, () => now);
    return {
        store,
        service,
        userA,
        userB,
        now,
        [Symbol.asyncDispose]: () => store.close(),
    };
}

export async function openDocsHttp(now?: () => number) {
    const ctx = await createTestApp({ now });
    const u0 = await ctx.registerUser("docs_owner");
    const u1 = await ctx.registerUser("docs_other");
    const cookies = [u0.cookie, u1.cookie] as const;

    const req = (
        path: string,
        method = "GET",
        body?: unknown,
        owner: 0 | 1 = 0,
        headers?: Record<string, string>,
    ) => ctx.request(path, { method, body, cookie: cookies[owner], headers });
    const ok = async <T>(
        path: string,
        method = "GET",
        body?: unknown,
        owner: 0 | 1 = 0,
    ): Promise<T> => expectOk<T>(await req(path, method, body, owner));
    const status = async (
        path: string,
        method = "GET",
        body?: unknown,
        owner: 0 | 1 = 0,
    ): Promise<number> => (await req(path, method, body, owner)).status;

    return {
        req,
        anon: (path: string, method = "GET") => ctx.request(path, { method }),
        ok,
        status,
        listIds: async (path: string, owner: 0 | 1 = 0) =>
            (await ok<DocumentPageDto>(path, "GET", undefined, owner)).items
                .map((i) => i.id),
        createDoc: (body: Record<string, unknown> = {}, owner: 0 | 1 = 0) =>
            ok<DocumentDto>("/api/documents", "POST", body, owner),
        patchDoc: (
            id: string,
            body: Record<string, unknown>,
            owner: 0 | 1 = 0,
        ) => ok<DocumentDto>(`/api/documents/${id}`, "PATCH", body, owner),
        deleteDoc: (
            doc: Pick<DocumentDto, "id" | "version">,
            owner: 0 | 1 = 0,
        ) => req(
            `/api/documents/${doc.id}?version=${doc.version}`,
            "DELETE",
            undefined,
            owner,
        ),
        createNb: (
            name: string,
            parentId: string | null = null,
            owner: 0 | 1 = 0,
        ) => ok<DocumentNotebookDto>(
            "/api/document-notebooks",
            "POST",
            parentId === null ? { name } : { name, parentId },
            owner,
        ),
        [Symbol.asyncDispose]: () => ctx.close(),
    };
}

export type DocsHttpEnv = Awaited<ReturnType<typeof openDocsHttp>>;
