import { and, eq, isNull } from "drizzle-orm";
import type { DatabaseStore, SearchDatabase } from "../../db/database.ts";
import { documents, documentSettings } from "../../db/schema.ts";
import type {
    DocumentSettingsDto,
    UpdateDocumentSettingsInput,
} from "../../shared/documents.ts";
import { DocumentNotFoundError, DocumentValidationError } from "./errors.ts";

const VALID_PAPER_SIZES: Record<DocumentSettingsDto["paperSize"], true> = {
    a4: true,
    letter: true,
};
const VALID_ORIENTATIONS: Record<DocumentSettingsDto["orientation"], true> = {
    portrait: true,
    landscape: true,
};

export function validateSettingsInput(
    input: UpdateDocumentSettingsInput,
): void {
    if (!VALID_PAPER_SIZES[input.paperSize]) {
        throw new DocumentValidationError("纸张大小仅支持 A4 或 Letter");
    }
    if (!VALID_ORIENTATIONS[input.orientation]) {
        throw new DocumentValidationError("纸张方向仅支持纵向或横向");
    }

    const margins = [
        input.marginTopMm,
        input.marginRightMm,
        input.marginBottomMm,
        input.marginLeftMm,
    ];
    for (const val of margins) {
        if (
            typeof val !== "number" || !Number.isFinite(val) || val < 5 ||
            val > 50
        ) {
            throw new DocumentValidationError(
                "页边距必须在 5 mm 至 50 mm 之间",
            );
        }
    }
}

export class DocumentSettingsService {
    private readonly store: DatabaseStore;
    private readonly now: () => number;

    constructor(
        store: DatabaseStore,
        now: () => number = Date.now,
    ) {
        this.store = store;
        this.now = now;
    }

    #toDto(row: DocumentSettingsDto): DocumentSettingsDto {
        return {
            paperSize: row.paperSize,
            orientation: row.orientation,
            marginTopMm: row.marginTopMm,
            marginRightMm: row.marginRightMm,
            marginBottomMm: row.marginBottomMm,
            marginLeftMm: row.marginLeftMm,
            updatedAt: row.updatedAt,
        };
    }

    async #assertLiveDocument(
        db: SearchDatabase,
        userId: string,
        documentId: string,
    ): Promise<void> {
        const rows = await db
            .select({ id: documents.id })
            .from(documents)
            .where(
                and(
                    eq(documents.id, documentId),
                    eq(documents.userId, userId),
                    isNull(documents.deletedAt),
                ),
            )
            .limit(1);
        if (rows.length === 0) throw new DocumentNotFoundError();
    }

    async #findSettings(
        db: SearchDatabase,
        userId: string,
        documentId: string,
    ): Promise<DocumentSettingsDto | null> {
        const [row] = await db
            .select()
            .from(documentSettings)
            .where(
                and(
                    eq(documentSettings.documentId, documentId),
                    eq(documentSettings.userId, userId),
                ),
            )
            .limit(1);
        return row ? this.#toDto(row) : null;
    }

    async get(
        userId: string,
        documentId: string,
    ): Promise<DocumentSettingsDto> {
        return await this.store.run(async (db) => {
            await this.#assertLiveDocument(db, userId, documentId);

            const existing = await this.#findSettings(db, userId, documentId);
            if (existing) return existing;

            const defaults: DocumentSettingsDto = {
                paperSize: "a4",
                orientation: "portrait",
                marginTopMm: 20,
                marginRightMm: 20,
                marginBottomMm: 20,
                marginLeftMm: 20,
                updatedAt: this.now(),
            };

            await db
                .insert(documentSettings)
                .values({ documentId, userId, ...defaults })
                .onConflictDoNothing();

            return (await this.#findSettings(db, userId, documentId)) ??
                defaults;
        });
    }

    async update(
        userId: string,
        documentId: string,
        input: UpdateDocumentSettingsInput,
    ): Promise<DocumentSettingsDto> {
        validateSettingsInput(input);

        return await this.store.run(async (db) => {
            await this.#assertLiveDocument(db, userId, documentId);

            const fields: DocumentSettingsDto = {
                paperSize: input.paperSize,
                orientation: input.orientation,
                marginTopMm: input.marginTopMm,
                marginRightMm: input.marginRightMm,
                marginBottomMm: input.marginBottomMm,
                marginLeftMm: input.marginLeftMm,
                updatedAt: this.now(),
            };

            await db
                .insert(documentSettings)
                .values({ documentId, userId, ...fields })
                .onConflictDoUpdate({
                    target: documentSettings.documentId,
                    set: fields,
                });

            return fields;
        });
    }
}
