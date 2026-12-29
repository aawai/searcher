import type { ToolDefinition } from "./tools.ts";
import type { ImageProposalPart } from "../../shared/ai/image-studio.ts";
import * as v from "valibot";
export const imageProposalTools: ToolDefinition[] = [
    "generate_image",
    "edit_image",
].map((name) => ({
    type: "function",
    function: {
        name,
        description:
            (name === "edit_image"
                ? "建议编辑图片，用户另选原图"
                : "建议生成图片") + "。仅提出建议，不执行，不声称已生成。",
        parameters: {
            type: "object",
            properties: {
                prompt: { type: "string", minLength: 1, maxLength: 4000 },
                count: { type: "integer", minimum: 1, maximum: 4 },
            },
            required: ["prompt"],
        },
    },
}));
export const imageArguments = {
    prompt: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(4000)),
    count: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(4)),
};
export function imageProposalPart(
    name: string,
    args: unknown,
): ImageProposalPart | null {
    if (!imageProposalTools.some((t) => t.function.name === name)) return null;
    const parsed = v.safeParse(
        v.strictObject({
            ...imageArguments,
            count: v.optional(imageArguments.count, 1),
        }),
        args,
    );
    return parsed.success
        ? {
              type: "image-proposal",
              edit: name === "edit_image",
              ...parsed.output,
          }
        : null;
}
