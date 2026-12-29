import type { Page } from "playwright";
import { apiRequest } from "./production-app.ts";
import type { DocumentDto } from "../../../src/shared/documents.ts";

/** Poll the real server; Playwright waitForFunction does not await async predicates. */
export async function waitForDocument(
    page: Page,
    id: string,
    accepts: (document: DocumentDto) => boolean,
): Promise<DocumentDto> {
    const deadline = performance.now() + 10_000;
    let latest: DocumentDto | undefined;
    while (performance.now() < deadline) {
        latest = await apiRequest<DocumentDto>(page, `/api/documents/${id}`);
        if (accepts(latest)) return latest;
        await page.evaluate(() =>
            new Promise<void>((resolve) => {
                requestAnimationFrame(() => resolve());
            })
        );
    }
    throw new Error(
        `Document ${id} did not converge: version=${latest?.version}, body tail=${
            latest?.body.slice(-200)
        }`,
    );
}
