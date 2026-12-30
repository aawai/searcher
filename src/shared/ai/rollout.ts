/** Stages are cumulative. Reading existing content, stopping work and safe cleanup never need a new grant. */
export const aiFeatures = [
    "chat",
    "spaces",
    "knowledge",
    "images",
    "artifacts",
    "research",
    "comparison",
    "models",
] as const;
export type AiFeature = (typeof aiFeatures)[number];
export type AiStage = "read" | "write" | "send";
export type AiRollout = Record<AiFeature, AiStage>;
export type AiRolloutResponse = AiRollout & {
    reason?: "account" | "deployment" | "invalid" | "production";
};
export function aiStage(stage: AiStage): AiRollout {
    return Object.fromEntries(
        aiFeatures.map((feature) => [feature, stage]),
    ) as AiRollout;
}
export function permitted(
    policy: AiRollout,
    feature: AiFeature,
    needed: AiStage,
) {
    return (
        needed === "read" ||
        policy[feature] === "send" ||
        (needed === "write" && policy[feature] === "write")
    );
}
