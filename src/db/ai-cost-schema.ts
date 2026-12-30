import { integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { aiProviders } from "./ai-schema.ts";
import { users } from "./schema.ts";

export const aiModelRates = sqliteTable("ai_model_rates", {
    providerId: text("provider_id").notNull().references(() => aiProviders.id, { onDelete: "cascade" }),
    modelId: text("model_id").notNull(),
    rateJson: text("rate_json").notNull(),
    updatedAt: integer("updated_at").notNull(),
}, (t) => [primaryKey({ columns: [t.providerId, t.modelId] })]);

export const aiRestoreState = sqliteTable("ai_restore_state", {
    id: integer("id").primaryKey(),
    lineage: text("lineage").notNull(),
    snapshotAt: integer("snapshot_at"),
    blockedAt: integer("blocked_at"),
    releasedAt: integer("released_at"),
    releasedBy: text("released_by"),
});

// Acknowledgement of a disclosure, never an authorization to start work.
export const aiCostConsents = sqliteTable("ai_cost_consents", {
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    riskHash: text("risk_hash").notNull(),
    createdAt: integer("created_at").notNull(),
}, (t) => [primaryKey({ columns: [t.userId, t.riskHash] })]);
