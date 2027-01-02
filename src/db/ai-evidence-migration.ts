import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { getTableColumns, type Table } from "drizzle-orm";
import { migrateCheckId } from "../features/ai/capability-policy.ts";
import { aiModels, aiProviders } from "./ai-schema.ts";
import { aiCapabilityChecks } from "./ai-capability-schema.ts";

type RecordValue = Record<string, unknown>;
function record(value: unknown): value is RecordValue {
    return !!value && typeof value === "object" && !Array.isArray(value);
}

function convertMetadata(raw: string | null, id: string) {
    let meta: unknown;
    try {
        meta = raw === null ? {} : JSON.parse(raw);
    } catch {
        throw new Error(`Invalid AI metadata JSON for model ${id}`);
    }
    const invalid = () => new Error(`Inconsistent AI evidence for model ${id}`);
    if (!record(meta)) throw invalid();
    // A merged catalog or extension declaration alone cannot prove primary visibility.
    let primaryField = false;
    let extension = meta.discoveryMode === "cliproxyapi" || meta.homeChat !== undefined;
    if (meta.discoveryMode === "cliproxyapi") delete meta.discoveryMode;
    const signals = meta.homeChat;
    if (signals !== undefined) {
        if (!record(signals) || meta.legacyChat !== undefined ||
            Object.values(signals).some((value) => typeof value !== "boolean")) throw invalid();
        meta.legacyChat = signals;
        delete meta.homeChat;
    }
    const declarations: RecordValue = {};
    for (const fields of [meta.fields, meta.manualFields]) {
        if (fields === undefined) continue;
        if (!record(fields)) throw invalid();
        for (const [name, field] of Object.entries(fields)) {
            if (!record(field)) throw invalid();
            for (const evidence of [field, field.automatic]) {
                if (evidence === undefined) continue;
                if (!record(evidence)) throw invalid();
                if (typeof evidence.source !== "string" || !Object.hasOwn(evidence, "value")) throw invalid();
                if (evidence === field) {
                    // Unknown collection time must never be replaced by migration time.
                    evidence.version ??= "legacy";
                    evidence.updatedAt ??= 0;
                    if (typeof evidence.version !== "string" || typeof evidence.updatedAt !== "number") throw invalid();
                }
                if (evidence.source === "provider") primaryField = true;
                if (evidence.source !== "home") continue;
                extension = true;
                evidence.source = "legacy";
                if (name === "chat" && record(signals)) {
                    if (signals.chat === undefined) evidence.source = "derived";
                    else if (signals.chat !== evidence.value) throw invalid();
                }
                if (evidence !== field) declarations[name] = { ...evidence, version: "legacy", updatedAt: 0 };
            }
        }
    }
    if (record(signals) && typeof signals.chat === "boolean") {
        declarations.chat = { value: signals.chat, source: "legacy", version: "legacy", updatedAt: 0 };
    }
    for (const [name, declaration] of Object.entries(declarations)) {
        const fields = (meta.fields ??= {}) as RecordValue;
        const existing = fields[name];
        if (!record(existing) || !["legacy", "provider"].includes(String(existing.source))) fields[name] = declaration;
        if (name === "reasoning" && record(declaration) && record(declaration.value) &&
            (declaration.value.status === "unsupported" || declaration.value.status === "supported")) {
            const caps = (meta.capabilities ??= {}) as RecordValue;
            const discovered = (caps.discovered ??= {}) as RecordValue;
            if (!record(discovered.reasoning) ||
                (declaration.value.status === "unsupported" && discovered.reasoning.status !== "unsupported")) {
                discovered.reasoning = declaration.value;
            }
        }
    }
    const known = primaryField || meta.catalogSource === "manual" ||
        (!extension && (meta.catalogSource === "provider" || meta.discoveryMode === "openai-compatible"));
    if (!known) meta.legacyUnverified = true;
    return JSON.stringify(meta);
}

// Read the pre-rebuild rows using the same SQLite boolean conversion as the
// policy layer. In particular, 1 and true hash differently in a check ID.
function decoder<T extends Table>(table: T) {
    const columns = Object.entries(getTableColumns(table));
    return (row: Record<string, SQLOutputValue>): T["$inferSelect"] => {
        const result: RecordValue = {};
        for (const [key, column] of columns) {
            const value = row[column.name];
            result[key] = value === null ? null : column.mapFromDriverValue(value);
        }
        return result;
    };
}

export function migrateAiEvidence(db: DatabaseSync) {
    const providerRow = decoder(aiProviders);
    const modelRow = decoder(aiModels);
    const checkRow = decoder(aiCapabilityChecks);
    const models = db.prepare("SELECT * FROM ai_models WHERE provider_id=?");
    const checks = db.prepare("SELECT * FROM ai_capability_checks WHERE model_pk=?");
    const bind = db.prepare("UPDATE ai_capability_checks SET configuration_id=? WHERE model_pk=? AND purpose=?");
    const save = db.prepare("UPDATE ai_models SET metadata_json=? WHERE id=?");
    for (const row of db.prepare("SELECT * FROM ai_providers").iterate()) {
        const provider = providerRow(row);
        if (row.discovery_mode === "cliproxyapi" && provider.protocol !== "openai-compatible") {
            console.warn(`Normalizing invalid native discovery mode for AI provider ${provider.id}`);
        }
        for (const item of models.all(provider.id)) {
            const model = modelRow(item);
            const json = convertMetadata(model.metadataJson, model.id);
            for (const previous of checks.all(model.id)) {
                const check = checkRow(previous);
                const next = migrateCheckId(provider, model, check, json);
                if (next && next !== check.configurationId) bind.run(next, model.id, check.purpose);
            }
            if (json !== model.metadataJson) save.run(json, model.id);
        }
    }
}

/**
 * Idempotently rebind legacy same-connection capability checks whose database
 * ran an earlier 0076 migration without the evidence conversion hook.
 * Never modifies metadata_json and never resurrects checks across changed credentials.
 */
export function repairLegacyCapabilityChecks(db: DatabaseSync) {
    if (!db.prepare("SELECT 1 FROM ai_capability_checks LIMIT 1").get()) return;
    const providerRow = decoder(aiProviders);
    const modelRow = decoder(aiModels);
    const checkRow = decoder(aiCapabilityChecks);
    const models = db.prepare(
        "SELECT DISTINCT m.* FROM ai_models m INNER JOIN ai_capability_checks c ON c.model_pk=m.id WHERE m.provider_id=?",
    );
    const checks = db.prepare("SELECT * FROM ai_capability_checks WHERE model_pk=?");
    const bind = db.prepare("UPDATE ai_capability_checks SET configuration_id=? WHERE model_pk=? AND purpose=?");
    for (const row of db.prepare(
        "SELECT DISTINCT p.* FROM ai_providers p INNER JOIN ai_models m ON m.provider_id=p.id INNER JOIN ai_capability_checks c ON c.model_pk=m.id",
    ).all()) {
        const provider = providerRow(row);
        for (const item of models.all(provider.id)) {
            const model = modelRow(item);
            for (const previous of checks.all(model.id)) {
                const check = checkRow(previous);
                // nativeWebSearch has identical string binding shapes pre/post 0076,
                // and legacyWebMode intentionally ignores connection denials.
                if (check.purpose === "nativeWebSearch") continue;
                const next = migrateCheckId(provider, model, check, model.metadataJson);
                if (next && next !== check.configurationId) bind.run(next, model.id, check.purpose);
            }
        }
    }
}
