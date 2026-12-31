import { createHash } from "node:crypto";
import type { E2eHarness } from "./production-app.ts";

// Original, fictional survey data. No customer text, credentials or provider calls.
const observations = [
    ["东堤", "海风越过胸墙，雨水集中在背风面的伸缩缝。", "检查缝内密封胶是否开裂，记录横向裂纹的宽度。"],
    ["南台", "低潮时露出的基础与岩台之间有盐霜。", "在同一潮位拍两张定点照片，核实锚栓保护层厚度。"],
    ["西窗", "玻璃边缘的凝水与窗框锈蚀带重合。", "先疏通排水槽，再复核强风过后的渗水范围。"],
    ["北梯", "塔壁内侧的铁梯比外侧栏杆干燥。", "检查螺栓、焊点和扶手连接处，必要时更换垫片。"],
    ["灯室", "透镜基座在阵风中有轻微振动。", "对照同一时间的振动与风速记录，不用单次读数下结论。"],
    ["环廊", "东北角的滴水线被盐渍堵塞，混凝土局部剥落。", "圈定松动范围，维修前临时封闭下方步道。"],
] as const;
const fieldNotes = observations.map(([station, finding, action], i) =>
    `### ${station} · 记录 ${i + 1}\n\n${finding}${action}\n\n- 复测间隔：${i + 2} 周\n- 对照点：${station}外沿的白色刻度线`,
).join("\n\n");
export const readSample = {
    question: "灯塔如何抵御海风？请对照沿海巡检记录，说明最先要处理的问题。",
    short: "## 先检查地基和连接件\n\n圆形截面能分散风压，但岩基上的锚固同样重要。先确认锚栓和底座的状态，再处理门窗渗水。\n\n> 盐雾痕迹不是结构失稳的证据。",
    long: `## 风压从哪里来\n\n塔身迎风面受压，背面和两侧出现负压。收分的圆形塔身能减少局部风压集中；真正决定抗倾覆能力的，还有基础、锚固和岩层的完整性。\n\n> 先隔离环廊下方的松动区域，再安排近距离检查。不能仅凭盐渍颜色判断裂缝深度。\n\n### 建议的处理顺序\n\n1. 记录潮位和风向，标出本次无法靠近的位置。\n2. 复核岩基、塔脚和灯室连接件。\n3. 在同一潮位复拍，区分新裂纹与旧修补痕迹。\n\n| 观测点 | 建议 |\n| --- | --- |\n| 环廊 | 临时封闭后再清理松动混凝土 |\n| 塔脚 | 先拍照，再决定是否需要开槽检查 |\n\n${fieldNotes}\n\n## 传感器读数\n\n| 位置 | 采集批次 | 峰值时间（本地） | 风向记录 | 传感器序列号 | 复核照片编号 | 防护层厚度 |\n| --- | --- | --- | --- | --- | --- | --- |\n${observations.map(([site], i) => `| ${site} | COAST-2026-0${i + 1} | 2026-10-21T09:3${i}:10 | 东北偏北 | LIGHTHOUSE-WIND-CH-${i + 11}-0321 | SURVEY-${i}-LONG-EXPOSURE | ${i + 14} mm |`).join("\n")}\n\n\x60\x60\x60ts\nconst stations = ${JSON.stringify(observations.map(([station]) => station))};\nconst nextInspection = stations.map(station => ({ station, compareWith: 'tidal-datum/2026/10/21/reference/photographs/north-atlantic-coastal-inspection-archive', requireSecondReading: true }));\n\x60\x60\x60\n\n[实测与设计风速的区别](https://field-notes.invalid/read)；原始记录索引：https://field-notes.invalid/2026/10/${"long-site-identifier-".repeat(7)}survey\n\n**结论**：优先排除坠物风险，再在相同条件下复测，分开记录结构风险和日常维护。`,
    resources: `![侧面图](https://field-notes.invalid/side.png)\n\n![][ref]\n\n[ref]: https://field-notes.invalid/ref.png\n\n[![灯室](https://field-notes.invalid/lamp.png)](https://field-notes.invalid/read)\n\n![](/api/ai/images/controlled-image/grid)\n\n<picture><source srcset="https://field-notes.invalid/source.png"><img src="https://field-notes.invalid/raw.png"></picture>\n\n[不可执行](javascript:alert(1))\n\n${["svg", "xml", ""].map((language) => `\x60\x60\x60${language}\n<svg xmlns="http://www.w3.org/2000/svg"><image href="https://field-notes.invalid/inside.svg" /></svg>\n\x60\x60\x60`).join("\n\n")}`,
};
export const identitySample = {
    provider: "北岸气象与海洋工程联合实验室 · 图文分析服务（沿海站）",
    model: "海事综合分析与图像校核模型 · 长上下文推理版 2026.10",
    imageId: "coastal-photography-studio-panorama-and-portrait-hd-2026-10-21",
    path: "/tenant/coastal-engineering/field-observations/isolated-research-gateway/v1",
    title: "海岸巡检记录与灯塔维护计划：同一潮位的照片对照、现场记录和复测安排",
    source: "海岸巡检台账",
};
export const imageSample = {
    prompt: "海边灯塔，傍晚，有薄雾",
    items: [
        { prompt: "横向海岸线，远处有灯塔", aspectRatio: "16:9" },
        { prompt: "竖向灯塔，近处有礁石", aspectRatio: "9:16" },
    ],
};
const stateScenarios = {
    mixed: ["hold-1", "save-1", "hold-2", "stop-2", "reconcile"],
    failure: ["save-1", "reject-2", "retry-2-explicit"],
    missing: ["accept", "drop-receipt", "reopen", "same-key-check"],
    access: ["dispatch", "revoke", "disconnect", "404"],
    recovery: ["offline", "failed-successor", "recover-text", "unresolved-risk"],
};
export const workspaceManifest = {
    seed: "coast-2026-10-21-v1",
    source: "web/e2e/helpers/ai-workspace-samples.ts",
    samples: Object.fromEntries(Object.entries({ READ: readSample, IDENTITY: identitySample, STATE: { imageSample, stateScenarios } })
        .map(([id, data]) => [id, createHash("sha256").update(JSON.stringify(data)).digest("hex")])),
    photos: "web/e2e/helpers/ai-photos.ts",
    stateScenarios,
};

interface ReadingFixture {
    conversationId: string;
    userMessageId: string;
    assistantMessageId: string;
    providerId: string;
    modelId: string;
}

export async function seedReading(harness: E2eHarness, user: ReadingFixture) {
    await harness.app.store.nativeTransaction((db) => {
        const question = db.prepare("UPDATE ai_messages SET content=? WHERE id=?");
        question.run(readSample.question, user.userMessageId);
        question.run(readSample.long, user.assistantMessageId);
        db.prepare(`INSERT INTO ai_messages(id,conversation_id,parent_message_id,role,content,provider_id,model_id,created_at)
            SELECT 'coast-alternative',conversation_id,parent_message_id,role,?,provider_id,model_id,created_at+1 FROM ai_messages WHERE id=?`)
            .run(readSample.short, user.assistantMessageId);
        db.prepare("UPDATE ai_models SET display_name=? WHERE id=?").run(identitySample.model, user.modelId);
        db.prepare("UPDATE ai_providers SET name=? WHERE id=?").run(identitySample.provider, user.providerId);
        db.prepare("UPDATE ai_conversations SET title=? WHERE id=?").run(identitySample.title, user.conversationId);
        db.prepare(`INSERT INTO ai_conversations(id,user_id,title,created_at,updated_at)
            SELECT 'coast-previous',user_id,title,created_at-3600000,updated_at-3600000 FROM ai_conversations WHERE id=?`)
            .run(user.conversationId);
    });
}
