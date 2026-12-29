import { requireStage } from "./rollout.ts";
import * as v from "valibot";
import type { Routes } from "@internal/hono/routes.ts";
import {
    validator,
    jsonFields,
    queryFields,
} from "@internal/validator/hono.ts";
import type { AppEnv, AppDeps } from "../../serve/env.ts";
import type { AiService } from "./service.ts";
import { aiResponse } from "./ai-response.ts";
import { purposes } from "@shared/ai/capability.ts";
import { ProbeFields } from "./capability-probe.ts";

const key = v.pipe(v.string(), v.minLength(1), v.maxLength(120));
const spaceId = v.optional(key);
export function registerCapabilityRoutes(
    routes: Routes<AppEnv>,
    _deps: AppDeps,
    service: AiService,
) {
    service.tasks.register(
        "capability.probe",
        service.providers.capabilityExecutor(),
    );
    routes.get(
        "/api/ai/model-defaults",
        validator(queryFields({ spaceId })),
        (c, data) =>
            aiResponse(c, () =>
                service.providers.capabilities(c.get("user").id, data.spaceId),
            ),
    );
    routes.patch(
        "/api/ai/model-defaults",
        validator(
            jsonFields({
                spaceId,
                purpose: v.picklist(purposes),
                modelPk: v.nullable(key),
            }),
        ),
        (c, data) =>
            aiResponse(c, () => {
                if (data.spaceId)
                    requireStage(c.get("user").id, "spaces", "write");
                return service.providers.setPurposeDefault(
                    c.get("user").id,
                    data.purpose,
                    data.modelPk,
                    data.spaceId,
                );
            }),
    );
    routes.post(
        "/api/ai/capability-checks",
        validator(jsonFields({ ...ProbeFields, requestKey: key })),
        (c, data) =>
            aiResponse(c, async () => {
                const userId = c.get("user").id;
                const { requestKey, ...payload } = data;
                const task = await service.tasks.submit(userId, {
                    kind: "capability.probe",
                    payload,
                    confirmUnknownCost: true,
                    requestKey,
                });
                return await service.tasks.wait(userId, task.taskId);
            }),
    );
}
