import type { ToolDefinition } from "./tools.ts";
import type { ImageProposalPart } from "../../shared/ai/image-studio.ts";
import * as v from "valibot";
import { geminiRatios } from "@shared/ai/image-studio.ts";
const aspectRatio = { type: "string", enum: geminiRatios };
const prompt = { type: "string", minLength: 1, maxLength: 4000 };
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
                : "建议生成图片") + "。仅提出建议，不执行，不声称已生成。多规格使用 items，优先于 count 和 aspectRatio。",
        parameters: {
            type: "object",
            properties: {
                prompt,
                aspectRatio,
                items: {
                    type: "array", minItems: 1, maxItems: 4,
                    items: { type: "object", properties: { prompt, aspectRatio }, required: ["aspectRatio"] },
                },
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
            aspectRatio: v.optional(v.picklist(geminiRatios)),
            items: v.optional(v.pipe(v.array(v.strictObject({
                aspectRatio: v.picklist(geminiRatios),
                prompt: v.optional(imageArguments.prompt),
            })), v.minLength(1), v.maxLength(4))),
        }),
        args,
    );
    if (!parsed.success) return null;
    const { prompt, count, items, aspectRatio } = parsed.output;
    return {
        type: "image-proposal",
        edit: name === "edit_image",
        prompt,
        count: items?.length ?? count,
        ...(items ? { items: items.map(({ aspectRatio: size, ...item }) => ({ size, ...item })) }
            : aspectRatio && { size: aspectRatio }),
    };
}
