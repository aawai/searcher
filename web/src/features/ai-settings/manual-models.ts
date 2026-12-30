import type { ModelChoice, PreviewModel } from "@shared/ai/provider-preview.ts";
import { geminiModelId, type ProviderProtocol } from "@shared/ai/provider-protocol.ts";

const purposeNames: Record<string, "chat" | "imageGeneration" | "imageEditing"> = {
    对话: "chat", 生成: "imageGeneration", 编辑: "imageEditing",
};

export function parseManualModels(raw: string, protocol: ProviderProtocol) {
    const rows = new Map<string, ModelChoice>();
    let duplicates = 0;
    let error = "";
    function add(choice: ModelChoice) {
        if (error) return;
        if (protocol === "gemini") {
            const id = geminiModelId(choice.id);
            if (!id) {
                error = "请输入有效的 Gemini 模型 ID。";
                return;
            }
            choice.id = id;
        }
        const previous = rows.get(choice.id);
        if (previous) {
            if (previous.alias !== choice.alias || previous.chat !== choice.chat ||
                previous.imageGeneration !== choice.imageGeneration || previous.imageEditing !== choice.imageEditing) {
                error = `同一 ID 的别名或用途不一致：${choice.id}`;
            } else duplicates++;
        } else if (!choice.id || choice.id.length > 256 || rows.size >= 100) {
            error = "最多添加 100 个模型，每个 ID 为 1 至 256 个字符。";
        } else rows.set(choice.id, choice);
    }
    for (const line of raw.split(/\r?\n/)) {
        if (error) break;
        if (!line.trim()) continue;
        if (!line.includes("\t")) {
            for (const id of line.split(/[\s,，]+/)) if (id) add({ id });
            continue;
        }
        const [id, alias, purposes = "", extra] = line.split("\t").map((cell) => cell.trim());
        if (extra !== undefined || alias.length > 100 || /[\s,，]/.test(id)) {
            error = "每行按 ID、别名、用途三列粘贴，别名最多 100 个字符。";
            break;
        }
        const choice: ModelChoice = alias ? { id, alias } : { id };
        for (const name of purposes.split(/[\s,，、]+/)) {
            if (!name) continue;
            const key = Object.hasOwn(purposeNames, name) ? purposeNames[name] : undefined;
            if (!key || (key !== "chat" && (protocol === "anthropic" || protocol === "ollama"))) {
                error = `当前协议不支持此用途：${name}`;
                break;
            }
            choice[key] = true;
        }
        add(choice);
    }
    const models: PreviewModel[] = error ? [] : Array.from(rows.keys(), (id) => ({
        id, displayName: id, source: "unknown", chat: false, imageGeneration: false,
        imageEditing: false, imageProtocol: protocol === "gemini" ? "gemini" : "openai", streaming: false, vision: false, tools: false,
    }));
    return { models, rows, duplicates, error };
}
