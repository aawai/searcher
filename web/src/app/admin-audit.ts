import {
    AUDIT_ACTIONS,
    AUDIT_CATEGORIES,
    AUDIT_CATEGORY_PREFIXES,
    type AuditAction,
    type AuditCategory as AuditCategoryBase,
    isThemeId,
} from "@shared/contracts.ts";
import { SEARCH_ENGINES } from "@shared/engines.ts";
import { THEME_LABELS } from "../design-system/theme.ts";
import { DOCUMENT_LOCK_POLICY_OPTIONS } from "../features/documents/document-lock-api.ts";

type AuditActionGroup = "用户" | "系统" | "AI";
export type AuditCategory = AuditCategoryBase | "";
export type AuditCategoryKind = AuditCategoryBase | "other";

interface AuditActionMeta {
    label: string;
    /** Overwrites or removes data that cannot be recovered from the log. */
    danger?: true;
}

const CATEGORY_TO_GROUP: Readonly<Record<AuditCategoryBase, AuditActionGroup>> =
    {
        user: "用户",
        system: "系统",
        ai: "AI",
    };

const AUDIT_ACTION_META: Record<AuditAction, AuditActionMeta> = {
    "admin.user.create": { label: "创建用户" },
    "admin.user.disable": { label: "禁用用户" },
    "admin.user.enable": { label: "启用用户" },
    "admin.user.reset_password": { label: "重置密码" },
    "admin.user.delete": { label: "删除用户", danger: true },
    "document.lock.setup": { label: "设置私密文档密码" },
    "document.lock.password_change": { label: "修改私密文档密码" },
    "document.lock.password_reset": { label: "重置私密文档密码" },
    "admin.system.settings_update": { label: "修改系统设置" },
    "admin.system.config_export": { label: "导出配置" },
    "admin.system.config_import": { label: "导入配置", danger: true },
    "admin.backup.create": { label: "创建备份" },
    "admin.backup.restore": { label: "还原备份", danger: true },
    "ai.provider.create": { label: "添加 AI 服务商" },
    "ai.provider.update": { label: "修改 AI 服务商" },
    "ai.provider.delete": { label: "删除 AI 服务商", danger: true },
    "ai.provider.refresh": { label: "刷新模型列表" },
    "ai.model.update": { label: "修改模型" },
    "ai.quota.update": { label: "调整共享额度" },
    "ai.web_search.update": { label: "修改联网搜索" },
    "ai.web_search.delete": { label: "清除联网搜索", danger: true },
};

function isAuditAction(action: string): action is AuditAction {
    return (AUDIT_ACTIONS as readonly string[]).includes(action);
}

/** Filter options in contract order, grouped for the select's optgroups. */
export const AUDIT_ACTION_GROUPS: readonly {
    group: AuditActionGroup;
    actions: readonly { value: AuditAction; label: string }[];
}[] = AUDIT_CATEGORIES.map((category) => ({
    group: CATEGORY_TO_GROUP[category],
    actions: AUDIT_ACTIONS
        .filter((action) => describeAuditCategory(action) === category)
        .map((action) => ({
            value: action,
            label: AUDIT_ACTION_META[action].label,
        })),
}));

export function parseAuditActionFilter(value: string): AuditAction | "" {
    return isAuditAction(value) ? value : "";
}

/** Maps an audit action to its top-level category for filtering and visual grouping. */
export function describeAuditCategory(action: string): AuditCategoryKind {
    for (const category of AUDIT_CATEGORIES) {
        if (AUDIT_CATEGORY_PREFIXES[category].some((p) => action.startsWith(p))) {
            return category;
        }
    }
    return "other";
}

/** Whether an audit action overwrites or removes data that cannot be recovered from the log. */
export function isDestructiveAuditAction(action: string): boolean {
    return isAuditAction(action)
        ? Boolean(AUDIT_ACTION_META[action].danger)
        : false;
}

/** Rows from before an action existed in the contract keep their raw key as a hint. */
export function describeAuditAction(action: string): {
    label: string;
    danger: boolean;
    rawKey?: string;
} {
    if (isAuditAction(action)) {
        const meta = AUDIT_ACTION_META[action];
        return { label: meta.label, danger: Boolean(meta.danger) };
    }
    return { label: "未知操作", danger: false, rawKey: action };
}

const SYSTEM_TARGET_LABELS: Readonly<Record<string, string>> = {
    settings: "系统设置",
    config: "系统配置",
    backup: "备份",
};

const TARGET_TYPE_LABELS: Readonly<Record<string, string>> = {
    user: "用户",
    system: "系统",
    ai_provider: "AI 服务商",
    user_document_lock: "私密文档锁",
};

/**
 * `label` names the object; `id` is the identifier still worth showing
 * (a user or provider id), absent when the label already says it all.
 */
export function describeAuditTarget(
    targetType: string,
    targetId: string | null,
    metadata: Record<string, unknown> | null,
): { label: string; id: string | null } {
    if (targetType === "system") {
        const label = targetId ? SYSTEM_TARGET_LABELS[targetId] : undefined;
        return label
            ? { label, id: null }
            : { label: TARGET_TYPE_LABELS.system, id: targetId };
    }
    const username = metadata?.username;
    if (targetType === "user" && typeof username === "string") {
        return { label: `@${username}`, id: targetId };
    }
    return {
        label: TARGET_TYPE_LABELS[targetType] ?? targetType,
        id: targetId,
    };
}

const withUnit = (unit: string) => (value: unknown) =>
    `${String(value)} ${unit}`;

const yesNo = (value: unknown) =>
    value === true ? "是" : value === false ? "否" : String(value);

const formatRole = (value: unknown) =>
    value === "admin"
        ? "管理员"
        : value === "user"
        ? "普通用户"
        : String(value);

/** Label and value formatter of every metadata key the server records. */
const METADATA_FIELDS: Readonly<
    Record<string, { label: string; format?: (value: unknown) => string }>
> = {
    displayName: { label: "显示名称" },
    autoLockPolicy: {
        label: "自动锁定",
        format: (value) =>
            DOCUMENT_LOCK_POLICY_OPTIONS.find((p) => p.value === value)?.label ??
                String(value),
    },
    forcedChange: { label: "待改密", format: yesNo },
    softDelete: { label: "保留恢复期", format: yesNo },
    auditRetentionDays: { label: "审计保留", format: withUnit("天") },
    allowRegistration: { label: "允许访客注册", format: yesNo },
    defaultEngine: {
        label: "默认搜索引擎",
        format: (value) =>
            SEARCH_ENGINES.find((engine) => engine.id === value)?.label ??
                String(value),
    },
    defaultTheme: {
        label: "默认主题",
        format: (value) =>
            typeof value === "string" && isThemeId(value)
                ? THEME_LABELS[value]
                : String(value),
    },
    defaultSearchTarget: {
        label: "打开方式",
        format: (value) =>
            value === "new"
                ? "新标签页"
                : value === "same"
                ? "当前标签页"
                : String(value),
    },
    importedProvidersCount: { label: "导入服务商", format: withUnit("个") },
    createdProvidersCount: { label: "新建服务商", format: withUnit("个") },
    updatedProvidersCount: { label: "更新服务商", format: withUnit("个") },
    importedModelsCount: { label: "同步模型", format: withUnit("个") },
    manifestCreatedAt: {
        label: "备份生成于",
        format: (value) =>
            typeof value === "number"
                ? new Date(value).toLocaleString("zh-CN", { hour12: false })
                : String(value),
    },
    snapshotCreated: { label: "还原前快照", format: yesNo },
    snapshotPath: { label: "快照位置" },
    users: { label: "用户数", format: withUnit("位") },
    documents: { label: "文档数", format: withUnit("篇") },
    webapps: { label: "应用数", format: withUnit("个") },
    name: { label: "名称" },
    modelsEnabled: {
        label: "启用模型",
        format: (value) =>
            typeof value === "boolean" ? yesNo(value) : `${String(value)} 个`,
    },
    role: { label: "角色", format: formatRole },
    version: { label: "版本" },
    providerName: { label: "服务商" },
    modelId: { label: "模型 ID" },
};

/** Keys already expressed by the action or target columns. */
const METADATA_SHOWN_ELSEWHERE = new Set(["username", "disabled"]);

function formatFallbackValue(value: unknown): string {
    if (typeof value === "object" && value !== null) {
        try {
            return JSON.stringify(value);
        } catch {
            return String(value);
        }
    }
    return String(value);
}

export function describeAuditMetadata(
    metadata: Record<string, unknown> | null,
): { label: string; value: string }[] {
    if (!metadata) return [];
    return Object.entries(metadata)
        .filter(([key, value]) =>
            !METADATA_SHOWN_ELSEWHERE.has(key) && value !== undefined &&
            value !== null
        )
        .map(([key, value]) => {
            const field = METADATA_FIELDS[key];
            return {
                label: field?.label ?? key,
                value: field?.format
                    ? field.format(value)
                    : formatFallbackValue(value),
            };
        });
}
