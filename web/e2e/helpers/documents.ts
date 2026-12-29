import type { BrowserContext, BrowserContextOptions, Page } from "playwright";
import type {
    CreateDocumentInput,
    DocumentDto,
} from "../../../src/shared/documents.ts";
import { ensureSidebarOpen } from "./library.ts";
import {
    type E2eHarness,
    openAuthenticatedPage,
    openE2eHarness,
} from "./production-app.ts";

export interface DocumentSeed {
    note(input: CreateDocumentInput): Promise<DocumentDto>;
    notebook(name: string, parentId?: string | null): Promise<{ id: string }>;
}

export function documentSeed(context: BrowserContext, origin: string): DocumentSeed {
    async function post<R>(endpoint: string, data: object): Promise<R> {
        const res = await context.request.post(origin + endpoint, {
            headers: { Origin: origin },
            data,
        });
        if (!res.ok()) {
            throw new Error(
                `POST ${endpoint} ${res.status()}: ${await res.text()}`,
            );
        }
        return (await res.json()).data as R;
    }
    return {
        note: (input) => post<DocumentDto>("/api/documents", input),
        notebook: (name, parentId = null) =>
            post<{ id: string }>("/api/document-notebooks", { name, parentId }),
    };
}

// Seed the authenticated session before first render. Keep writes ordered:
// the tree's row order and pagination depend on insertion order.
export async function openDocumentPage<T>(
    harness: E2eHarness,
    username: string,
    seed: (api: DocumentSeed, context: BrowserContext) => Promise<T>,
    contextOptions: BrowserContextOptions = {
        viewport: { width: 1440, height: 900 },
    },
    path = "/",
    displayName?: string,
) {
    const { origin } = harness;
    let fixture!: T;
    const session = await openAuthenticatedPage(harness, {
        username,
        plainAppearance: true,
        ...(displayName && { displayName }),
        contextOptions,
        path,
        beforeGoto: async ({ context }) => {
            fixture = await seed(documentSeed(context, origin), context);
        },
    });
    return { ...session, fixture };
}

export async function openTreeFixture<T, S>(
    selectors: (page: Page) => T,
    seed: (api: DocumentSeed, context: BrowserContext) => Promise<S>,
    options?: BrowserContextOptions,
) {
    const harness = await openE2eHarness({ domOnly: true });
    try {
        const session = await openDocumentPage(
            harness,
            "document_tree",
            seed,
            options,
            "/?view=notes",
        );
        harness.cleanup.use(session);
        const { page, context, fixture } = session;
        await ensureSidebarOpen(page);
        return {
            page,
            context,
            origin: harness.origin,
            ui: selectors(page),
            ids: fixture,
            [Symbol.asyncDispose]: () => harness.close(),
        };
    } catch (error) {
        await harness.close();
        throw error;
    }
}
