import type { AiModelDto } from "@shared/ai/types.ts";

export type EditorAiPresetId =
    | "summarize"
    | "polish"
    | "expand"
    | "condense"
    | "translate"
    | "explain"
    | "continue"
    | "title"
    | "todos"
    | "tags-links";

export type EditorAiPresetKind =
    | "rewrite"
    | "generate"
    | "explain"
    | "title"
    | "todos"
    | "tags-links";

export interface EditorAiPreset {
    id: EditorAiPresetId;
    label: string;
    kind: EditorAiPresetKind;
    instruction: string;
}

export const EDITOR_AI_SELECTION_PRESETS: readonly EditorAiPreset[] = [
    {
        id: "polish",
        label: "润色",
        kind: "rewrite",
        instruction:
            "请在不改变原意的前提下润色目标文本，使其表达更自然、流畅、专业，直接输出修改后的正文。",
    },
    {
        id: "expand",
        label: "扩写",
        kind: "rewrite",
        instruction:
            "请在保持原有逻辑和语气的前提下适度扩写目标文本，补充细节与清晰度，直接输出扩写后的正文。",
    },
    {
        id: "condense",
        label: "精简",
        kind: "rewrite",
        instruction:
            "请在保留核心信息的前提下精简目标文本，去除冗余表达，直接输出精简后的正文。",
    },
    {
        id: "translate",
        label: "翻译",
        kind: "rewrite",
        instruction:
            "请将目标文本在中英文之间互译（中文译为地道英文，英文或其他语言译为流畅中文），直接输出译文。",
    },
    {
        id: "explain",
        label: "解释",
        kind: "explain",
        instruction:
            "请用清晰易懂的语言解释目标文本中的核心概念、逻辑或背景，输出简洁的 Markdown 说明。",
    },
];

export const EDITOR_AI_NOTE_PRESETS: readonly EditorAiPreset[] = [
    {
        id: "summarize",
        label: "总结",
        kind: "generate",
        instruction: "请提炼以下内容的核心要点，输出简洁清晰的 Markdown 摘要。",
    },
    {
        id: "continue",
        label: "续写",
        kind: "generate",
        instruction:
            "请顺着当前文档的思路、语气和结构自然续写下一段内容，直接输出续写正文，不要重复已有段落。",
    },
    {
        id: "polish",
        label: "润色",
        kind: "rewrite",
        instruction:
            "请在不改变原意的前提下润色以下文字，使其表达更自然、流畅、专业，直接输出修改后的正文。",
    },
    {
        id: "title",
        label: "生成标题",
        kind: "title",
        instruction:
            "请根据这篇文档的内容，提供 3 个简洁、准确、不同风格的中文或双语标题候选。请仅输出 JSON 字符串数组，例如 [\"标题一\", \"标题二\", \"标题三\"]。",
    },
    {
        id: "todos",
        label: "提取待办",
        kind: "todos",
        instruction:
            "请从文档中提炼可执行事项，严格输出标准 Markdown 任务清单（每行以 `- [ ] ` 开头），不要输出额外解释；如无明确待办则输出 `- [ ] 暂无明确待办`。",
    },
    {
        id: "tags-links",
        label: "标签与双链",
        kind: "tags-links",
        instruction:
            "请根据文档内容，从候选池及正文主题中推荐最相关的标签与关联文档。",
    },
];

/** Default preset list exported for backwards compatibility. */
export const EDITOR_AI_PRESETS: readonly EditorAiPreset[] = [
    EDITOR_AI_NOTE_PRESETS[0],
    EDITOR_AI_SELECTION_PRESETS[0],
    EDITOR_AI_SELECTION_PRESETS[1],
    EDITOR_AI_SELECTION_PRESETS[3],
];

export const EDITOR_AI_SYSTEM_INSTRUCTION =
    "你是文档编辑器内的写作助手。请直接输出可直接插入或替换到 Markdown 文档中的内容，避免多余的寒暄或元解释。";

export const MAX_EDITOR_AI_CONTEXT_CHARS = 10_000;
export const SELECTION_SURROUNDING_CHARS = 800;

export interface EditorAiOutlineHeading {
    level: number;
    text: string;
}

export interface EditorAiContext {
    /** Selected text when user has an active selection; empty string otherwise. */
    selectedText: string;
    /** Display title of the current note. */
    noteTitle: string;
    /** Full Markdown body of the current note (used as fallback when no selection). */
    noteBody: string;
    /** Optional nearby text before selection (read-only background context). */
    beforeSelection?: string;
    /** Optional nearby text after selection (read-only background context). */
    afterSelection?: string;
    /** Optional H1-H6 outline used when truncating long full-note prompts. */
    outline?: readonly EditorAiOutlineHeading[];
    /** Optional cursor offset in `noteBody` for long-note windowing. */
    cursorOffset?: number;
    /** Optional persisted document id for Ask handoff & self-link filtering. */
    documentId?: string;
}

export interface EditorAiPromptResult {
    prompt: string;
    truncated: boolean;
}

export function pickDefaultAiModel(
    models: readonly AiModelDto[],
): AiModelDto | null {
    return models.find((m) => m.isDefault) ?? models[0] ?? null;
}

function modelPreferenceStorageKey(userId?: string): string {
    return `searcher:editor-ai-model:${userId || "default"}`;
}

export function readPreferredEditorAiModelId(
    storage: Storage | null | undefined,
    userId?: string,
): string | null {
    if (!storage) return null;
    try {
        const value = storage.getItem(modelPreferenceStorageKey(userId));
        return value && value.trim().length > 0 ? value.trim() : null;
    } catch {
        return null;
    }
}

export function writePreferredEditorAiModelId(
    storage: Storage | null | undefined,
    userId: string | undefined,
    modelId: string,
): void {
    if (!storage) return;
    try {
        storage.setItem(modelPreferenceStorageKey(userId), modelId);
    } catch {
        // Ignore storage quota or private mode restrictions.
    }
}

/** Resolves preferred model -> default model -> first usable model. */
export function resolveEditorAiModel(
    models: readonly AiModelDto[],
    preferredId: string | null | undefined,
): AiModelDto | null {
    if (models.length === 0) return null;
    if (preferredId) {
        const matched = models.find((m) => m.id === preferredId);
        if (matched) return matched;
    }
    return pickDefaultAiModel(models);
}

/**
 * Builds the user prompt for Editor AI Assist.
 * - Selection mode attaches note title + nearby surrounding context as read-only `<note_context>`.
 * - Full-note mode preserves outline + head/cursor/tail excerpts when body exceeds `maxContextChars`.
 */
export function buildEditorAiPromptDetail(
    instruction: string,
    context: EditorAiContext,
    maxContextChars = MAX_EDITOR_AI_CONTEXT_CHARS,
): EditorAiPromptResult {
    const cleanInstruction = instruction.trim();
    const hasSelection = context.selectedText.trim().length > 0;
    const title = context.noteTitle || "无标题文档";

    if (hasSelection) {
        const rawSelection = context.selectedText.trim();
        const truncated = rawSelection.length > maxContextChars;
        const target = truncated
            ? rawSelection.slice(0, maxContextChars)
            : rawSelection;
        const suffix = truncated
            ? `\n[内容已截断，仅包含前 ${maxContextChars} 字符]`
            : "";

        const before = (context.beforeSelection ?? "").trim().slice(
            -SELECTION_SURROUNDING_CHARS,
        );
        const after = (context.afterSelection ?? "").trim().slice(
            0,
            SELECTION_SURROUNDING_CHARS,
        );

        if (before || after) {
            const contextLines: string[] = [`文档标题：${title}`];
            if (before) contextLines.push(`前文参考：\n${before}`);
            if (after) contextLines.push(`后文参考：\n${after}`);
            return {
                truncated,
                prompt:
                    `${cleanInstruction}\n\n请仅针对 <target_selection> 输出处理结果；<note_context> 仅供保持术语和语气一致，请勿重复输出背景内容。\n\n<note_context>\n${
                        contextLines.join("\n\n")
                    }\n</note_context>\n\n以下是选区文本：\n<target_selection>\n${target}${suffix}\n</target_selection>`,
            };
        }

        return {
            truncated,
            prompt:
                `${cleanInstruction}\n\n以下是选区文本：\n\n${target}${suffix}`,
        };
    }

    const rawBody = context.noteBody.trim();
    if (!rawBody) {
        return {
            truncated: false,
            prompt: `${cleanInstruction}\n\n（当前文档暂无正文，标题：${title}）`,
        };
    }

    if (rawBody.length <= maxContextChars) {
        return {
            truncated: false,
            prompt:
                `${cleanInstruction}\n\n以下是当前文档「${title}」：\n\n${rawBody}`,
        };
    }

    const outlineLines = (context.outline ?? []).slice(0, 30).map((item) =>
        `${"#".repeat(Math.max(1, Math.min(6, item.level)))} ${item.text}`
    );
    const outlineBlock = outlineLines.length > 0
        ? `文档大纲：\n${outlineLines.join("\n")}\n\n`
        : "";
    const budget = Math.max(1, maxContextChars);

    let excerpt: string;
    const cursor = context.cursorOffset;
    if (
        typeof cursor === "number" &&
        cursor > Math.floor(budget * 0.4) &&
        cursor < rawBody.length
    ) {
        const headBudget = Math.floor(budget * 0.35);
        const windowBudget = budget - headBudget;
        const winStart = Math.max(
            headBudget,
            cursor - Math.floor(windowBudget / 2),
        );
        const winEnd = Math.min(rawBody.length, winStart + windowBudget);
        excerpt = `${rawBody.slice(0, headBudget)}\n\n[…中间内容已省略…]\n\n${
            rawBody.slice(winStart, winEnd)
        }`;
    } else {
        excerpt = rawBody.slice(0, budget);
    }

    return {
        truncated: true,
        prompt:
            `${cleanInstruction}\n\n以下是当前文档「${title}」：\n\n${outlineBlock}${excerpt}\n[内容已截断，仅包含前 ${maxContextChars} 字符]`,
    };
}

export function buildEditorAiPrompt(
    instruction: string,
    context: EditorAiContext,
    maxContextChars = MAX_EDITOR_AI_CONTEXT_CHARS,
): string {
    return buildEditorAiPromptDetail(instruction, context, maxContextChars)
        .prompt;
}

export interface TagAndLinkCandidates {
    knownTags: readonly string[];
    knownNoteTitles: readonly string[];
}

export function buildTagAndLinkPrompt(
    context: EditorAiContext,
    candidates: TagAndLinkCandidates,
    maxContextChars = MAX_EDITOR_AI_CONTEXT_CHARS,
): EditorAiPromptResult {
    const base = buildEditorAiPromptDetail(
        "请分析这篇文档的主题，从候选列表中优先挑选匹配的标签和关联文档，并可补充最多 2 个新标签。",
        context,
        maxContextChars,
    );
    const tagsList = candidates.knownTags.slice(0, 30).join(", ") || "（暂无）";
    const notesList = candidates.knownNoteTitles.slice(0, 30).map((t) =>
        `[[${t}]]`
    ).join("、") || "（暂无）";

    return {
        truncated: base.truncated,
        prompt: `${base.prompt}\n\n已有标签候选：${tagsList}\n已有文档标题候选：${notesList}\n\n严格要求：\n1. 仅输出一个 JSON 对象，格式为 {"tags":["标签1","标签2"],"links":["已有文档标题"]}；\n2. tags 最多 5 个，不要带 # 号，不要纯数字或空格；\n3. links 最多 5 个，只能严格从「已有文档标题候选」中挑选完全一致的标题，禁止虚构不存在的文档。`,
    };
}

export interface DiffSegment {
    type: "equal" | "delete" | "insert";
    text: string;
}

const DIFF_TOKEN_REGEX =
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[A-Za-z0-9_]+|\s+|[^\s]/gu;

function tokenizeForDiff(text: string): string[] {
    return text.match(DIFF_TOKEN_REGEX) ?? [];
}

function mergeAdjacentDiff(segments: DiffSegment[]): DiffSegment[] {
    const merged: DiffSegment[] = [];
    for (const seg of segments) {
        if (!seg.text) continue;
        const prev = merged[merged.length - 1];
        if (prev && prev.type === seg.type) {
            prev.text += seg.text;
        } else {
            merged.push({ ...seg });
        }
    }
    return merged;
}

function lcsDiffTokens(a: readonly string[], b: readonly string[]): DiffSegment[] {
    const n = a.length;
    const m = b.length;
    const cols = m + 1;
    const dp = new Uint32Array((n + 1) * cols);

    for (let i = n - 1; i >= 0; i--) {
        const rowOffset = i * cols;
        const nextRowOffset = (i + 1) * cols;
        for (let j = m - 1; j >= 0; j--) {
            if (a[i] === b[j]) {
                dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1;
            } else {
                const down = dp[nextRowOffset + j];
                const right = dp[rowOffset + j + 1];
                dp[rowOffset + j] = down >= right ? down : right;
            }
        }
    }

    const result: DiffSegment[] = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
        if (a[i] === b[j]) {
            result.push({ type: "equal", text: a[i] });
            i++;
            j++;
        } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
            result.push({ type: "delete", text: a[i] });
            i++;
        } else {
            result.push({ type: "insert", text: b[j] });
            j++;
        }
    }
    while (i < n) result.push({ type: "delete", text: a[i++] });
    while (j < m) result.push({ type: "insert", text: b[j++] });

    return mergeAdjacentDiff(result);
}

/**
 * Lightweight zero-dependency LCS diff between `original` and `revised`.
 * Uses CJK-char / ASCII-word tokens for concise selections and falls back to
 * line-level diff when token count exceeds 800 to stay O(1ms).
 */
export function computeTextDiff(
    original: string,
    revised: string,
): DiffSegment[] {
    if (original === revised) {
        return original ? [{ type: "equal", text: original }] : [];
    }
    if (!original) return [{ type: "insert", text: revised }];
    if (!revised) return [{ type: "delete", text: original }];

    const aTokens = tokenizeForDiff(original);
    const bTokens = tokenizeForDiff(revised);
    if (aTokens.length <= 800 && bTokens.length <= 800) {
        return lcsDiffTokens(aTokens, bTokens);
    }

    const aLines = original.split(/(?<=\n)/);
    const bLines = revised.split(/(?<=\n)/);
    if (aLines.length <= 600 && bLines.length <= 600) {
        return lcsDiffTokens(aLines, bLines);
    }
    return [
        { type: "delete", text: original },
        { type: "insert", text: revised },
    ];
}

// Mirrors src/features/documents/links-tags.ts validation rules without importing backend src.
const BODY_TAG_PATTERN =
    /(?:^|[\s(\[{（【「『,，。、;；：])#([\p{L}\p{N}_](?:[\p{L}\p{N}_/-]*[\p{L}\p{N}_])?)/gu;
const SINGLE_VALID_TAG_PATTERN =
    /^[\p{L}\p{N}_](?:[\p{L}\p{N}_/-]*[\p{L}\p{N}_])?$/u;
const PURE_NUMERIC_PATTERN = /^\p{N}+$/u;
const WIKILINK_PATTERN = /\[\[([^[\]\r\n]+?)\]\]/g;

export function normalizeEditorTag(raw: string): string {
    return raw.trim().replace(/^#+/, "").trim().toLowerCase();
}

export function isValidEditorTag(normalized: string): boolean {
    if (!normalized) return false;
    if (PURE_NUMERIC_PATTERN.test(normalized)) return false;
    if (normalized.includes("//")) return false;
    return SINGLE_VALID_TAG_PATTERN.test(normalized);
}

export function normalizeEditorLinkTarget(title: string): string {
    return title.trim().replace(/\s+/gu, " ").toLowerCase();
}

export function extractExistingBodyTagsAndLinks(
    body: string,
): { tags: string[]; links: string[] } {
    const tags: string[] = [];
    const seenTags = new Set<string>();
    const links: string[] = [];
    const seenLinks = new Set<string>();

    // Strip fenced code blocks and inline code spans before scanning
    const stripped = body
        .replace(/```[\s\S]*?```/g, " ")
        .replace(/`[^`\n]+`/g, " ");

    BODY_TAG_PATTERN.lastIndex = 0;
    for (const match of stripped.matchAll(BODY_TAG_PATTERN)) {
        const normalized = normalizeEditorTag(match[1] ?? "");
        if (isValidEditorTag(normalized) && !seenTags.has(normalized)) {
            seenTags.add(normalized);
            tags.push(normalized);
        }
    }

    WIKILINK_PATTERN.lastIndex = 0;
    for (const match of stripped.matchAll(WIKILINK_PATTERN)) {
        const inner = match[1] ?? "";
        const pipeIdx = inner.indexOf("|");
        const target = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
        const key = normalizeEditorLinkTarget(target);
        if (key && !seenLinks.has(key)) {
            seenLinks.add(key);
            links.push(key);
        }
    }

    return { tags, links };
}

function stripJsonFence(raw: string): string {
    const trimmed = raw.trim();
    const fenceMatch = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i.exec(trimmed);
    return fenceMatch ? fenceMatch[1].trim() : trimmed;
}

function cleanTitleCandidate(raw: string): string {
    return raw
        .trim()
        .replace(/^[-*•]\s+/, "")
        .replace(/^\d+[.)、]\s*/, "")
        .replace(/^#+\s*/, "")
        .replace(/^["'「『《【]+/, "")
        .replace(/["'」』》】]+$/, "")
        .trim();
}

/** Tolerant parser for 1–3 title suggestions from JSON arrays or bulleted/numbered lines. */
export function parseTitleSuggestions(raw: string): string[] {
    const cleaned = stripJsonFence(raw);
    if (!cleaned) return [];

    const candidates: string[] = [];
    try {
        const parsed = JSON.parse(cleaned);
        if (Array.isArray(parsed)) {
            for (const item of parsed) {
                if (typeof item === "string") candidates.push(item);
            }
        } else if (
            parsed && typeof parsed === "object" &&
            Array.isArray((parsed as { titles?: unknown }).titles)
        ) {
            for (const item of (parsed as { titles: unknown[] }).titles) {
                if (typeof item === "string") candidates.push(item);
            }
        }
    } catch {
        // Fallback: parse non-empty lines
        for (const line of cleaned.split(/\r?\n/)) {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith("```")) continue;
            candidates.push(trimmed);
        }
    }

    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const item of candidates) {
        const title = cleanTitleCandidate(item);
        if (!title || title.length > 100) continue;
        const key = title.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        deduped.push(title);
        if (deduped.length >= 3) break;
    }
    return deduped;
}

export interface SuggestedTagItem {
    value: string;
    isExisting: boolean;
}

export interface SuggestedLinkItem {
    title: string;
}

export interface TagAndLinkSuggestionsResult {
    tags: SuggestedTagItem[];
    links: SuggestedLinkItem[];
}

/**
 * Tolerant parser + strict contract filter for `#tags` and `[[wikilinks]]`.
 * - Rejects invalid tag syntax and tags already present in current note body.
 * - Matches `links` strictly against `knownNoteTitles` (excluding current note & existing links).
 */
export function parseTagAndLinkSuggestions(
    raw: string,
    options: {
        existingBodyTags: readonly string[];
        existingBodyLinks?: readonly string[];
        knownTags: readonly string[];
        knownNoteTitles: readonly string[];
        currentNoteTitle: string;
    },
): TagAndLinkSuggestionsResult {
    const cleaned = stripJsonFence(raw);
    if (!cleaned) return { tags: [], links: [] };

    const rawTags: string[] = [];
    const rawLinks: string[] = [];

    let parsedJson: unknown = null;
    try {
        parsedJson = JSON.parse(cleaned);
    } catch {
        const objMatch = /\{[\s\S]*\}/.exec(cleaned);
        if (objMatch) {
            try {
                parsedJson = JSON.parse(objMatch[0]);
            } catch {
                parsedJson = null;
            }
        }
    }

    if (parsedJson && typeof parsedJson === "object") {
        const record = parsedJson as { tags?: unknown; links?: unknown };
        if (Array.isArray(record.tags)) {
            for (const t of record.tags) {
                if (typeof t === "string") rawTags.push(t);
            }
        }
        if (Array.isArray(record.links)) {
            for (const l of record.links) {
                if (typeof l === "string") rawLinks.push(l);
            }
        }
    } else {
        // Fallback: extract inline #tags and [[wikilinks]] from freeform response
        const extracted = extractExistingBodyTagsAndLinks(cleaned);
        rawTags.push(...extracted.tags);
        WIKILINK_PATTERN.lastIndex = 0;
        for (const m of cleaned.matchAll(WIKILINK_PATTERN)) {
            if (m[1]) rawLinks.push(m[1]);
        }
    }

    const bodyTagSet = new Set(
        options.existingBodyTags.map(normalizeEditorTag),
    );
    const knownTagSet = new Set(options.knownTags.map(normalizeEditorTag));
    const tags: SuggestedTagItem[] = [];
    const seenTags = new Set<string>();

    for (const candidate of rawTags) {
        const normalized = normalizeEditorTag(candidate);
        if (
            !isValidEditorTag(normalized) ||
            bodyTagSet.has(normalized) ||
            seenTags.has(normalized)
        ) continue;
        seenTags.add(normalized);
        tags.push({ value: normalized, isExisting: knownTagSet.has(normalized) });
        if (tags.length >= 6) break;
    }

    const currentTitleKey = normalizeEditorLinkTarget(options.currentNoteTitle);
    const bodyLinkSet = new Set(
        (options.existingBodyLinks ?? []).map(normalizeEditorLinkTarget),
    );
    const knownTitleMap = new Map<string, string>();
    for (const title of options.knownNoteTitles) {
        const key = normalizeEditorLinkTarget(title);
        if (key && !knownTitleMap.has(key)) {
            knownTitleMap.set(key, title.trim());
        }
    }

    const links: SuggestedLinkItem[] = [];
    const seenLinks = new Set<string>();
    for (const candidate of rawLinks) {
        const stripped = candidate.trim().replace(/^\[\[/, "").replace(
            /\]\]$/,
            "",
        );
        const key = normalizeEditorLinkTarget(stripped);
        if (
            !key ||
            key === currentTitleKey ||
            bodyLinkSet.has(key) ||
            seenLinks.has(key)
        ) continue;
        const canonical = knownTitleMap.get(key);
        if (!canonical) continue;
        seenLinks.add(key);
        links.push({ title: canonical });
        if (links.length >= 6) break;
    }

    return { tags, links };
}

export function formatTagsAndLinksInsert(
    selectedTags: readonly string[],
    selectedLinks: readonly string[],
): string {
    const lines: string[] = [];
    if (selectedTags.length > 0) {
        lines.push(selectedTags.map((t) => `#${t}`).join(" "));
    }
    if (selectedLinks.length > 0) {
        lines.push(
            `相关文档：${selectedLinks.map((t) => `[[${t}]]`).join(" ")}`,
        );
    }
    return lines.join("\n");
}
