import { type SQL, sql } from "drizzle-orm";
import type {
    DocumentSearchFilters,
    DocumentSearchMatch,
} from "@shared/documents.ts";

export function filterDocuments(userId: string, input: DocumentSearchFilters) {
    const { notebookId, tag, scope } = input;
    const clauses: SQL[] = [];
    if (input.favorite) clauses.push(sql`AND d.is_favorite = 1`);
    if (scope === "tasks") clauses.push(sql`AND d.total_task_count > 0`);
    if (scope === "recent") clauses.push(sql`AND d.kind != 'inbox'`);
    if (scope === "snippets") {
        clauses.push(
            sql`AND (d.kind = 'snippet' OR d.primary_command IS NOT NULL)`,
        );
    }
    if (tag) {
        clauses.push(sql`AND d.is_locked = 0 AND EXISTS (
            SELECT 1 FROM document_tags t WHERE t.document_id = d.id
                AND t.user_id = ${userId} AND t.tag = ${tag})`);
    }
    if (notebookId) {
        clauses.push(
            input.descendants
                ? sql`AND d.notebook_id IN (
                WITH RECURSIVE folders(id) AS (
                    SELECT id FROM document_notebooks WHERE id = ${notebookId} AND user_id = ${userId}
                    UNION
                    SELECT n.id FROM document_notebooks n JOIN folders f ON n.parent_id = f.id WHERE n.user_id = ${userId}
                ) SELECT id FROM folders)`
                : sql`AND d.notebook_id = ${notebookId}`,
        );
    }
    return {
        key: JSON.stringify([
            scope ?? "all",
            notebookId,
            Boolean(input.descendants),
            Boolean(input.favorite),
            tag,
            input.sort ?? "relevance",
        ]),
        clause: sql.join(clauses, sql` `),
    };
}

/** Keep the UTF-16 offsets of the actual text, even with case-folding. */
export function matchDocument(query: string) {
    const terms = [...new Set(query.split(/\s+/))].map((word) => ({
        word,
        pattern: new RegExp(word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu"),
    }));
    return (
        title: string | null,
        body: string,
        version: number,
    ): DocumentSearchMatch => {
        const bodyTerms: string[] = [];
        const excerpts: string[] = [];
        let titleHit = false;
        for (const { word, pattern } of terms) {
            if (title && pattern.test(title)) titleHit = true;
            const hit = pattern.exec(body);
            if (!hit) continue;
            bodyTerms.push(word);
            if (
                excerpts.length === 3 ||
                excerpts.some((text) => pattern.test(text))
            )
                continue;
            const start = Math.max(0, hit.index - 8);
            const end = hit.index + hit[0].length + 36;
            excerpts.push(
                (start ? "…" : "") +
                    body.slice(start, end) +
                    (end < body.length ? "…" : ""),
            );
        }
        return { version, title: titleHit, bodyTerms, excerpts };
    };
}
