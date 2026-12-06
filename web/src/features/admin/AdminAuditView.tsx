import { type RefObject, useMemo, useRef, useState } from "react";
import { ChevronDown, RotateCcw } from "lucide-react";
import type { AuditAction, AuditLogDto } from "@shared/contracts.ts";
import { AdminPanelHeader } from "../../app/AdminShell.tsx";
import {
    AUDIT_ACTION_GROUPS,
    type AuditCategory,
    type AuditCategoryKind,
    describeAuditAction,
    describeAuditCategory,
    describeAuditMetadata,
    describeAuditTarget,
    isDestructiveAuditAction,
    parseAuditActionFilter,
} from "../../app/admin-audit.ts";
import { useLastDefined } from "../../app/shared-ui.tsx";
import {
    ManagementTable,
    Pagination,
    SearchField,
    StatusBanner,
    WorkspaceToolbar,
} from "../../components/searcher/semantic.tsx";
import {
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "../../components/ui/table.tsx";
import {
    Popover,
    PopoverContent,
    PopoverTrigger,
} from "../../components/ui/popover.tsx";
import {
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "../../components/ui/dialog.tsx";
import {
    Select,
    SelectContent,
    SelectGroup,
    SelectGroupLabel,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "../../components/ui/select.tsx";
import {
    RadioGroup,
    RadioGroupItem,
} from "../../components/ui/radio-group.tsx";
import { Button } from "../../components/ui/button.tsx";
import {
    AdminListStateCard,
    AdminPill,
    type AdminPillTone,
    AdminRefreshButton,
    CopyButton,
    formatAdminTime,
    formatAuditActor,
    InspectorRow,
    useCopyText,
    usePaginatedAdminList,
} from "./admin-shared.tsx";
import "./admin-users-audit.css";

const AUDIT_PAGE_SIZE = 25;

const AUDIT_ACTION_ITEMS = [
    { value: "", label: "全部操作" },
    ...AUDIT_ACTION_GROUPS.flatMap(({ actions }) =>
        actions.map(({ value, label }) => ({ value, label }))
    ),
];

const CATEGORY_OPTIONS: readonly { value: AuditCategory; label: string }[] = [
    { value: "", label: "全部" },
    { value: "user", label: "用户" },
    { value: "system", label: "系统" },
    { value: "ai", label: "AI" },
];

const CATEGORY_LABELS: Readonly<Record<AuditCategoryKind, string>> = {
    user: "用户",
    system: "系统",
    ai: "AI",
    other: "其他",
};

function actionPillTone(action: string): AdminPillTone {
    if (isDestructiveAuditAction(action)) return "danger";
    if (describeAuditCategory(action) === "ai") return "accent";
    if (action === "admin.user.create" || action === "admin.user.enable") {
        return "success";
    }
    if (
        action === "admin.user.disable" ||
        action === "admin.user.reset_password"
    ) {
        return "warning";
    }
    return "neutral";
}

function describeAuditRow(log: AuditLogDto) {
    return {
        action: describeAuditAction(log.action),
        target: describeAuditTarget(log.targetType, log.targetId, log.metadata),
        details: describeAuditMetadata(log.metadata),
        actor: formatAuditActor(log),
        time: formatAdminTime(log.createdAt, "full"),
        tone: actionPillTone(log.action),
    };
}

function CopyableIdButton({ id, label }: { id: string; label: string }) {
    const { copied, copyError, copy } = useCopyText();
    return (
        <div className="admin-inspector-copy-wrap">
            <div className="admin-inspector-copy-cell">
                <code className="admin-mono-value">{id}</code>
                <CopyButton
                    copied={copied}
                    label={label}
                    onCopy={() => void copy(id)}
                />
            </div>
            {copyError && (
                <p role="alert" className="admin-inline-alert">
                    复制失败，请手动选择并复制。
                </p>
            )}
        </div>
    );
}

/** Long ids show a prefix; the full id opens in a popover with copy support. */
function AuditTargetId({ id }: { id: string }) {
    const { copied, copyError, copy } = useCopyText();
    if (id.length <= 10) {
        return <span className="admin-ua-audit-id">{id}</span>;
    }
    const prefix = `${id.slice(0, 10)}…`;
    return (
        <Popover>
            <PopoverTrigger
                render={
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="admin-ua-audit-id admin-ua-audit-id-trigger"
                        aria-label={`${prefix} 查看完整 ID`}
                    />
                }
            >
                <span>{prefix}</span>
                <ChevronDown
                    size="1em"
                    className="icon-sm"
                    aria-hidden="true"
                />
            </PopoverTrigger>
            <PopoverContent
                side="bottom"
                align="start"
                className="admin-ua-id-popover"
                aria-label="完整对象 ID"
            >
                <div className="admin-ua-popover-row">
                    <span className="admin-ua-audit-id admin-ua-full-id">
                        {id}
                    </span>
                    <CopyButton
                        copied={copied}
                        label="对象 ID"
                        onCopy={() => void copy(id)}
                    />
                </div>
                {copyError && (
                    <p role="alert" className="admin-inline-alert">
                        复制失败，请手动选择并复制 ID。
                    </p>
                )}
            </PopoverContent>
        </Popover>
    );
}

function AuditSummaryChips(
    { details }: { details: { label: string; value: string }[] },
) {
    if (details.length === 0) {
        return <span className="admin-ua-muted">—</span>;
    }
    const visible = details.slice(0, 2);
    const remaining = details.length - visible.length;
    return (
        <div className="admin-meta-chips">
            {visible.map(({ label, value }) => (
                <span key={label} className="admin-meta-chip">
                    <span className="admin-meta-chip-label">{label}</span>
                    <span className="admin-meta-chip-value">{value}</span>
                </span>
            ))}
            {remaining > 0 && (
                <span className="admin-meta-chip admin-meta-chip--more">
                    +{remaining}
                </span>
            )}
        </div>
    );
}

function AuditActorChip(
    { actor }: { actor: { label: string; muted: boolean } },
) {
    return (
        <span
            className={actor.muted
                ? "admin-actor-chip admin-actor-chip--muted"
                : "admin-actor-chip"}
        >
            {actor.label}
        </span>
    );
}

function AuditInspectButton({
    log,
    onInspect,
}: {
    log: AuditLogDto;
    onInspect: (log: AuditLogDto, trigger: HTMLElement | null) => void;
}) {
    return (
        <Button
            type="button"
            variant="ghost"
            size="sm"
            className="admin-ua-detail-btn"
            onClick={(event) => onInspect(log, event.currentTarget)}
        >
            详情
        </Button>
    );
}

function AuditEventInspectorDialog({
    log,
    onClose,
    finalFocus,
}: {
    log: AuditLogDto | null;
    onClose: () => void;
    finalFocus: RefObject<HTMLElement | null>;
}) {
    const activeLog = useLastDefined(log);
    const row = activeLog ? describeAuditRow(activeLog) : null;
    const category = activeLog ? describeAuditCategory(activeLog.action) : null;

    return (
        <Dialog
            open={Boolean(log)}
            onOpenChange={(open) => {
                if (!open) onClose();
            }}
        >
            <DialogContent size="md" scrollable finalFocus={finalFocus}>
                <DialogHeader>
                    <DialogTitle>审计事件详情</DialogTitle>
                </DialogHeader>
                {activeLog && row && category && (
                    <div className="admin-inspector-body">
                        <div className="admin-audit-inspector-head">
                            <div className="admin-audit-inspector-action">
                                <AdminPill tone={row.tone}>
                                    {row.action.label}
                                </AdminPill>
                                <code className="admin-mono-tag">
                                    {activeLog.action}
                                </code>
                            </div>
                            <time className="admin-ua-muted admin-tabular admin-audit-inspector-time">
                                {row.time}
                            </time>
                        </div>

                        <dl className="admin-inspector-list">
                            <InspectorRow label="操作者">
                                {activeLog.actorDisplayName
                                    ? (
                                        <span>
                                            {activeLog.actorDisplayName}{" "}
                                            <span className="admin-ua-muted">
                                                ({row.actor.label})
                                            </span>
                                        </span>
                                    )
                                    : row.actor.label}
                            </InspectorRow>
                            <InspectorRow label="操作分类">
                                {CATEGORY_LABELS[category]}
                            </InspectorRow>
                            <InspectorRow label="操作对象">
                                {row.target.label}
                            </InspectorRow>
                            {row.target.id && (
                                <InspectorRow label="对象 ID">
                                    <CopyableIdButton
                                        key={row.target.id}
                                        id={row.target.id}
                                        label="对象 ID"
                                    />
                                </InspectorRow>
                            )}
                            <InspectorRow label="事件 ID">
                                <CopyableIdButton
                                    key={activeLog.id}
                                    id={activeLog.id}
                                    label="事件 ID"
                                />
                            </InspectorRow>
                        </dl>

                        <div className="admin-audit-inspector-section">
                            <h3 className="admin-audit-inspector-subtitle">
                                操作明细
                            </h3>
                            {row.details.length > 0
                                ? (
                                    <dl className="admin-inspector-list">
                                        {row.details.map(({ label, value }) => (
                                            <InspectorRow
                                                key={label}
                                                label={label}
                                                valueClassName="admin-tabular"
                                            >
                                                {value}
                                            </InspectorRow>
                                        ))}
                                    </dl>
                                )
                                : (
                                    <p className="admin-ua-muted admin-audit-empty-meta">
                                        暂无明细
                                    </p>
                                )}
                        </div>

                        <details className="admin-raw-json">
                            <summary>查看原始 JSON</summary>
                            <pre className="admin-raw-json-pre">
                                <code>
                                    {JSON.stringify(
                                        activeLog.metadata ?? {},
                                        null,
                                        2,
                                    )}
                                </code>
                            </pre>
                        </details>
                    </div>
                )}
                <DialogFooter>
                    <Button type="button" variant="outline" onClick={onClose}>
                        关闭
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

function AuditLogRow({
    log,
    onInspect,
}: {
    log: AuditLogDto;
    onInspect: (log: AuditLogDto, trigger: HTMLElement | null) => void;
}) {
    const { action, target, details, actor, time, tone } = describeAuditRow(
        log,
    );
    return (
        <TableRow>
            <TableCell className="admin-ua-audit-date-col admin-ua-nowrap admin-ua-muted admin-tabular">
                {time}
            </TableCell>
            <TableCell className="admin-ua-nowrap">
                <AuditActorChip actor={actor} />
            </TableCell>
            <TableCell className="admin-ua-audit-action-col">
                <div className="admin-ua-audit-action-stack">
                    <AdminPill tone={tone}>{action.label}</AdminPill>
                    {action.rawKey && (
                        <code className="admin-ua-audit-id">
                            {action.rawKey}
                        </code>
                    )}
                    <time className="admin-ua-audit-tablet-time admin-tabular">
                        {time}
                    </time>
                </div>
            </TableCell>
            <TableCell className="admin-ua-audit-target-col">
                <span className="admin-ua-audit-target">{target.label}</span>
                {target.id && <AuditTargetId id={target.id} />}
            </TableCell>
            <TableCell>
                <div className="admin-ua-audit-summary-cell">
                    <AuditSummaryChips details={details} />
                    <AuditInspectButton log={log} onInspect={onInspect} />
                </div>
            </TableCell>
        </TableRow>
    );
}

function AuditEventCard({
    log,
    onInspect,
}: {
    log: AuditLogDto;
    onInspect: (log: AuditLogDto, trigger: HTMLElement | null) => void;
}) {
    const { action, target, details, actor, time, tone } = describeAuditRow(
        log,
    );
    return (
        <article role="listitem" className="admin-ua-audit-card">
            <div className="admin-ua-audit-card-head">
                <div className="admin-ua-audit-action-stack">
                    <AdminPill tone={tone}>{action.label}</AdminPill>
                    {action.rawKey && (
                        <code className="admin-ua-audit-id">
                            {action.rawKey}
                        </code>
                    )}
                </div>
                <time className="admin-ua-card-time admin-ua-muted admin-tabular">
                    {time}
                </time>
            </div>
            <div className="admin-ua-audit-card-flow">
                <AuditActorChip actor={actor} />
                <span className="admin-ua-muted" aria-hidden="true">→</span>
                <span className="admin-ua-audit-target">{target.label}</span>
                {target.id && <AuditTargetId id={target.id} />}
            </div>
            <div className="admin-ua-audit-card-foot">
                <AuditSummaryChips details={details} />
                <AuditInspectButton log={log} onInspect={onInspect} />
            </div>
        </article>
    );
}

export function AdminAuditView() {
    const [auditCategory, setAuditCategory] = useState<AuditCategory>("");
    const [auditActionFilter, setAuditActionFilter] = useState<
        AuditAction | ""
    >("");
    const [inspectedLog, setInspectedLog] = useState<AuditLogDto | null>(null);
    const inspectorTriggerRef = useRef<HTMLElement | null>(null);

    const list = usePaginatedAdminList<AuditLogDto>({
        pageSize: AUDIT_PAGE_SIZE,
        buildUrl: (page, q) => {
            const qs = new URLSearchParams({
                page: String(page),
                limit: String(AUDIT_PAGE_SIZE),
            });
            if (auditCategory) qs.set("category", auditCategory);
            if (auditActionFilter) qs.set("action", auditActionFilter);
            if (q.trim()) qs.set("q", q.trim());
            return `/api/admin/audit-logs?${qs}`;
        },
        deps: [auditCategory, auditActionFilter],
    });

    const visibleActionGroups = useMemo(() => {
        if (!auditCategory) return AUDIT_ACTION_GROUPS;
        const expectedGroup = CATEGORY_LABELS[auditCategory];
        return AUDIT_ACTION_GROUPS.filter(({ group }) =>
            group === expectedGroup
        );
    }, [auditCategory]);

    function handleCategoryChange(next: unknown) {
        if (
            next !== "" && next !== "user" && next !== "system" &&
            next !== "ai"
        ) {
            return;
        }
        setAuditCategory(next);
        if (
            next && auditActionFilter &&
            describeAuditCategory(auditActionFilter) !== next
        ) {
            setAuditActionFilter("");
        }
        list.setPage(1);
    }

    function resetAllFilters() {
        setAuditCategory("");
        setAuditActionFilter("");
        list.clearSearch();
    }

    function openInspector(log: AuditLogDto, trigger: HTMLElement | null) {
        inspectorTriggerRef.current = trigger;
        setInspectedLog(log);
    }

    const hasActiveFilters = Boolean(
        auditCategory || auditActionFilter || list.submittedSearch,
    );
    const showStateCard = (!list.initialized && list.loading) ||
        list.items.length === 0;

    return (
        <div className="semantic-section">
            <AdminPanelHeader
                title="审计"
                meta={list.initialized ? `共 ${list.total} 条` : undefined}
                actions={
                    <AdminRefreshButton
                        loading={list.loading}
                        onRefresh={() => void list.load()}
                    />
                }
            />

            {list.error && (
                <StatusBanner tone="error" density="compact">
                    {list.error}
                </StatusBanner>
            )}

            <WorkspaceToolbar className="admin-ua-toolbar admin-ua-audit-toolbar">
                <form
                    role="search"
                    className="admin-ua-search-field"
                    onSubmit={list.handleSearchSubmit}
                >
                    <SearchField
                        name="auditSearch"
                        aria-label="搜索审计日志"
                        placeholder="按操作者、对象 ID 或明细搜索"
                        value={list.search}
                        onValueChange={list.handleSearchValueChange}
                    />
                </form>

                <div className="admin-ua-audit-controls">
                    <RadioGroup
                        variant="segmented"
                        aria-label="按分类筛选审计日志"
                        value={auditCategory}
                        onValueChange={handleCategoryChange}
                    >
                        {CATEGORY_OPTIONS.map(({ value, label }) => (
                            <RadioGroupItem key={value || "all"} value={value}>
                                {label}
                            </RadioGroupItem>
                        ))}
                    </RadioGroup>

                    <Select
                        items={AUDIT_ACTION_ITEMS}
                        value={auditActionFilter}
                        onValueChange={(next) => {
                            if (next !== null) {
                                setAuditActionFilter(
                                    parseAuditActionFilter(next),
                                );
                                list.setPage(1);
                            }
                        }}
                    >
                        <SelectTrigger
                            className="admin-ua-toolbar-select"
                            aria-label="按操作筛选审计日志"
                        >
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value="">全部操作</SelectItem>
                            {visibleActionGroups.map(({ group, actions }) => (
                                <SelectGroup key={group}>
                                    <SelectGroupLabel>{group}</SelectGroupLabel>
                                    {actions.map(({ value, label }) => (
                                        <SelectItem key={value} value={value}>
                                            {label}
                                        </SelectItem>
                                    ))}
                                </SelectGroup>
                            ))}
                        </SelectContent>
                    </Select>

                    {hasActiveFilters && (
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={resetAllFilters}
                        >
                            <RotateCcw
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                            <span>重置筛选</span>
                        </Button>
                    )}
                </div>
            </WorkspaceToolbar>

            {showStateCard
                ? (
                    <AdminListStateCard
                        initialized={list.initialized}
                        loading={list.loading}
                        error={list.error}
                        empty={list.items.length === 0}
                        loadingLabel="正在加载审计日志…"
                        errorTitle="无法加载审计日志"
                        emptyTitle={hasActiveFilters
                            ? "没有匹配的审计记录"
                            : "暂无审计记录"}
                        onRetry={() => void list.load()}
                        emptyAction={hasActiveFilters
                            ? (
                                <Button
                                    type="button"
                                    variant="outline"
                                    onClick={resetAllFilters}
                                >
                                    重置筛选
                                </Button>
                            )
                            : undefined}
                    />
                )
                : (
                    <>
                        <div className="admin-ua-desktop admin-surface admin-ua-table-surface">
                            <ManagementTable
                                caption="审计日志"
                                className="admin-ua-table"
                            >
                                <TableHeader>
                                    <TableRow>
                                        <TableHead
                                            scope="col"
                                            className="admin-ua-audit-date-col"
                                        >
                                            时间
                                        </TableHead>
                                        <TableHead scope="col">
                                            操作者
                                        </TableHead>
                                        <TableHead scope="col">操作</TableHead>
                                        <TableHead scope="col">对象</TableHead>
                                        <TableHead scope="col">
                                            详情
                                        </TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {list.items.map((log) => (
                                        <AuditLogRow
                                            key={log.id}
                                            log={log}
                                            onInspect={openInspector}
                                        />
                                    ))}
                                </TableBody>
                            </ManagementTable>
                        </div>

                        <div
                            className="admin-ua-mobile-list admin-surface"
                            role="list"
                            aria-label="审计日志列表"
                        >
                            {list.items.map((log) => (
                                <AuditEventCard
                                    key={log.id}
                                    log={log}
                                    onInspect={openInspector}
                                />
                            ))}
                        </div>

                        {list.totalPages > 1 && (
                            <Pagination
                                label="审计日志分页"
                                total={`共 ${list.total} 条`}
                                page={list.page}
                                pageCount={list.totalPages}
                                busy={list.loading}
                                onPageChange={list.setPage}
                            />
                        )}
                    </>
                )}

            <AuditEventInspectorDialog
                log={inspectedLog}
                onClose={() => setInspectedLog(null)}
                finalFocus={inspectorTriggerRef}
            />
        </div>
    );
}
