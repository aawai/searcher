import * as v from "valibot";
import type { Routes } from "@internal/hono/routes.ts";
import { jsonFields, param, validator } from "@internal/validator/hono.ts";
import { DatabaseStore } from "../../db/database.ts";
import type { AppDeps, AppEnv } from "../../serve/env.ts";
import type { AiService } from "./service.ts";
import { aiResponse } from "./ai-response.ts";
import { withAdmin } from "../auth/middleware.ts";
import { requireStage } from "./rollout.ts";
import { managePrice, manualSchema } from "./pricing.ts";

export function registerPricingRoutes(routes: Routes<AppEnv>, deps: AppDeps, _service: AiService) {
    const path = "/api/ai/models/:id/pricing";
    const id = param(v.pipe(v.string(), v.minLength(1), v.maxLength(120)));
    const now = deps.now ?? Date.now;
    routes.get(path, validator({ id }), (c, data) => withAdmin(c, () => aiResponse(c, () =>
        deps.store.read((db) => {
            const user = c.get("user");
            requireStage(user.id, "models", "read");
            return managePrice(DatabaseStore.activeConnection(db), user, data.id, now());
        }),
    )));
    routes.patch(path, validator({ id, ...jsonFields({
        revision: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
        manual: v.nullable(manualSchema),
    }) }), (c, data) => withAdmin(c, () => aiResponse(c, () =>
        deps.store.nativeTransaction((db) => {
            const user = c.get("user");
            requireStage(user.id, "models", "write");
            return managePrice(db, user, data.id, now(), data);
        }),
    )));
}
