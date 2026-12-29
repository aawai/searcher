import {
    integer,
    primaryKey,
    sqliteTable,
    text,
} from "drizzle-orm/sqlite-core";
import { users } from "./schema.ts";
import { aiModels } from "./ai-schema.ts";
import { purposes } from "../shared/ai/capability.ts";

// Retain removed model keys: a stale choice must never redirect to another provider.
export const aiPurposeDefaults = sqliteTable(
    "ai_purpose_defaults",
    {
        userId: text("user_id")
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        spaceId: text("space_id").notNull().default(""),
        purpose: text("purpose", { enum: purposes }).notNull(),
        modelPk: text("model_pk").notNull(),
    },
    (t) => [primaryKey({ columns: [t.userId, t.spaceId, t.purpose] })],
);
export const aiCapabilityChecks = sqliteTable(
    "ai_capability_checks",
    {
        modelPk: text("model_pk")
            .notNull()
            .references(() => aiModels.id, { onDelete: "cascade" }),
        purpose: text("purpose", { enum: purposes }).notNull(),
        configurationId: text("configuration_id").notNull(),
        checkedAt: integer("checked_at").notNull(),
        reason: text("reason"),
    },
    (t) => [primaryKey({ columns: [t.modelPk, t.purpose] })],
);
