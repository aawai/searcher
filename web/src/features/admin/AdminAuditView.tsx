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
import { Pagination } from "../../components/searcher/Pagination.tsx";
import {
    ManagementTable,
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
        <div className="admin-inspector-copy-wrap flex flex-col gap-1 min-w-0">
            <div className="admin-inspector-copy-cell flex items-center justify-between gap-2 min-w-0">
                <code className="admin-mono-value text-[var(--foreground)] [overflow-wrap:anywhere] min-w-0">{id}</code>
                <CopyButton
                    copied={copied}
                    label={label}
                    onCopy={() => void copy(id)}
                />
            </div>
            {copyError && (
                <p role="alert" className="admin-inline-alert m-0 px-3 py-1 text-[var(--danger)]">
                    复制失败，请手动复制
                </p>
            )}
        </div>
    );
}

/** Long ids show a prefix; the full id opens in a popover with copy support. */
function AuditTargetId({ id }: { id: string }) {
    const { copied, copyError, copy } = useCopyText();
    if (id.length <= 10) {
        return <span className="admin-ua-audit-id inline-flex items-center gap-1 text-[var(--muted)] [overflow-wrap:anywhere]">{id}</span>;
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
                        className="admin-ua-audit-id admin-ua-audit-id-trigger inline-flex items-center gap-1 px-2 text-[var(--muted)] [overflow-wrap:anywhere]"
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
                <div className="admin-ua-popover-row flex items-center gap-3 min-w-0">
                    <span className="admin-ua-audit-id inline-flex items-center gap-1 text-[var(--foreground)] [overflow-wrap:anywhere]">
                        {id}
                    </span>
                    <CopyButton
                        copied={copied}
                        label="对象 ID"
                        onCopy={() => void copy(id)}
                    />
                </div>
                {copyError && (
                    <p role="alert" className="admin-inline-alert m-0 px-3 py-1 text-[var(--danger)]">
                        复制失败，请手动复制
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
        return <span className="text-[var(--muted)]">—</span>;
    }
    const visible = details.slice(0, 2);
    const remaining = details.length - visible.length;
    return (
        <div className="admin-meta-chips flex flex-wrap items-center gap-1 min-w-0">
            {visible.map(({ label, value }) => (
                <span key={label} className="admin-meta-chip inline-flex items-baseline gap-1 max-w-full px-2 py-[var(--space-half)] rounded-[var(--radius-sm)] bg-[var(--surface-chip)] [overflow-wrap:anywhere]">
                    <span className="text-[var(--muted)]">{label}</span>
                    <span className="text-[var(--foreground)] font-medium tabular-nums">{value}</span>
                </span>
            ))}
            {remaining > 0 && (
                <span className="admin-meta-chip admin-meta-chip--more inline-flex items-baseline gap-1 max-w-full px-2 py-[var(--space-half)] rounded-[var(--radius-sm)] bg-[var(--surface-chip)] text-[var(--muted)] font-medium">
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
                ? "admin-actor-chip inline-flex items-center px-2 py-[var(--space-half)] rounded-[var(--radius-sm)] bg-[var(--surface-chip)] text-[var(--muted)] font-normal max-w-full [overflow-wrap:anywhere]"
                : "admin-actor-chip inline-flex items-center px-2 py-[var(--space-half)] rounded-[var(--radius-sm)] bg-[var(--surface-chip)] text-[var(--foreground)] font-medium max-w-full [overflow-wrap:anywhere]"}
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
            className="admin-ua-detail-btn shrink-0 text-[var(--muted)]"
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

    return (
        <Dialog
            open={Boolean(log)}
            onOpenChange={(open) => {
                if (!open) onClose();
            }}
        >
            <DialogContent size="md" scrollable finalFocus={finalFocus}>
                <DialogHeader>
                    <DialogTitle>审计详情</DialogTitle>
                </DialogHeader>
                {activeLog && row && (
                    <div className="admin-inspector-body flex flex-col gap-4 min-w-0">
                        <div className="admin-audit-inspector-head flex flex-wrap items-center justify-between gap-2">
                            <div className="admin-audit-inspector-action flex flex-wrap items-center gap-2 min-w-0">
                                <AdminPill tone={row.tone}>
                                    {row.action.label}
                                </AdminPill>
                                <code className="admin-mono-tag px-2 py-[var(--space-half)] rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-code-well)] text-[var(--muted)] [overflow-wrap:anywhere]">
                                    {activeLog.action}
                                </code>
                            </div>
                            <time className="text-[var(--muted)] tabular-nums admin-audit-inspector-time">
                                {row.time}
                            </time>
                        </div>

                        <dl className="admin-inspector-list flex flex-col m-0 rounded-[var(--control-radius)] overflow-hidden">
                            <InspectorRow label="操作者">
                                {activeLog.actorDisplayName
                                    ? (
                                        <span>
                                            {activeLog.actorDisplayName}{" "}
                                            <span className="text-[var(--muted)]">
                                                ({row.actor.label})
                                            </span>
                                        </span>
                                    )
                                    : row.actor.label}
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

                        {row.details.length > 0 && (
                            <div className="admin-audit-inspector-section flex flex-col gap-2">
                                <h3 className="admin-audit-inspector-subtitle m-0 font-semibold text-[var(--muted)]">
                                    操作明细
                                </h3>
                                <dl className="admin-inspector-list flex flex-col m-0 rounded-[var(--control-radius)] overflow-hidden">
                                    {row.details.map(({ label, value }) => (
                                        <InspectorRow
                                            key={label}
                                            label={label}
                                            valueClassName="tabular-nums"
                                        >
                                            {value}
                                        </InspectorRow>
                                    ))}
                                </dl>
                            </div>
                        )}

                        <details className="admin-raw-json rounded-[var(--control-radius)] overflow-hidden">
                            <summary className="px-3 py-2 font-medium text-[var(--muted)] cursor-pointer select-none">原始 JSON</summary>
                            <pre className="admin-raw-json-pre m-0 p-3 text-[var(--foreground)] overflow-x-auto">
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
            <TableCell className="admin-ua-audit-date-col whitespace-nowrap text-[var(--muted)] tabular-nums">
                {time}
            </TableCell>
            <TableCell className="whitespace-nowrap">
                <AuditActorChip actor={actor} />
            </TableCell>
            <TableCell className="admin-ua-audit-action-col whitespace-nowrap">
                <div className="admin-ua-audit-action-stack flex flex-col items-start gap-1">
                    <AdminPill tone={tone}>{action.label}</AdminPill>
                    {action.rawKey && (
                        <code className="admin-ua-audit-id inline-flex items-center gap-1 text-[var(--muted)] [overflow-wrap:anywhere]">
                            {action.rawKey}
                        </code>
                    )}
                    <time className="admin-ua-audit-tablet-time tabular-nums">
                        {time}
                    </time>
                </div>
            </TableCell>
            <TableCell className="admin-ua-audit-target-col">
                <span className="admin-ua-audit-target block text-[var(--foreground)] break-words">{target.label}</span>
                {target.id && <AuditTargetId id={target.id} />}
            </TableCell>
            <TableCell>
                <div className="admin-ua-audit-summary-cell flex items-center justify-between gap-2 min-w-0">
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
        <article role="listitem" className="admin-ua-audit-card flex flex-col gap-2 px-4 py-3 min-w-0">
            <div className="admin-ua-audit-card-head flex items-start justify-between gap-2 min-w-0">
                <div className="admin-ua-audit-action-stack flex flex-col items-start gap-1">
                    <AdminPill tone={tone}>{action.label}</AdminPill>
                    {action.rawKey && (
                        <code className="admin-ua-audit-id inline-flex items-center gap-1 text-[var(--muted)] [overflow-wrap:anywhere]">
                            {action.rawKey}
                        </code>
                    )}
                </div>
                <time className="admin-ua-card-time text-[var(--muted)] tabular-nums">
                    {time}
                </time>
            </div>
            <div className="admin-ua-audit-card-flow flex flex-wrap items-center gap-2 min-w-0">
                <AuditActorChip actor={actor} />
                <span className="text-[var(--muted)]" aria-hidden="true">→</span>
                <span className="admin-ua-audit-target block text-[var(--foreground)] break-words">{target.label}</span>
                {target.id && <AuditTargetId id={target.id} />}
            </div>
            <div className="admin-ua-audit-card-foot flex flex-wrap items-center justify-between gap-2 [&>.admin-ua-detail-btn]:ms-auto">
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

            <WorkspaceToolbar className="admin-ua-toolbar admin-ua-audit-toolbar items-center justify-between gap-3 py-0">
                <form
                    role="search"
                    className="admin-ua-search-field"
                    onSubmit={list.handleSearchSubmit}
                >
                    <SearchField
                        name="auditSearch"
                        aria-label="搜索审计日志"
                        placeholder="搜索操作者、对象或明细"
                        value={list.search}
                        onValueChange={list.handleSearchValueChange}
                    />
                </form>

                <div className="admin-ua-audit-controls flex flex-nowrap items-center flex-none gap-2 min-w-0 [&_[data-slot=radio-group][data-variant=segmented]]:min-w-fit [&_[data-slot=radio-group][data-variant=segmented]]:shrink-0">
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
                        loadingLabel="加载中…"
                        errorTitle="加载失败"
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
                        <div className="admin-ua-desktop admin-surface ui-surface-card admin-ua-table-surface min-w-0 overflow-hidden">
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
                            className="admin-ua-mobile-list admin-surface ui-surface-card min-w-0 overflow-hidden"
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
