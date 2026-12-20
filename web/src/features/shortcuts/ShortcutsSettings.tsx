import { Fragment } from "react";
import {
    SettingsGroup,
    SettingsRow,
} from "../../components/searcher/semantic.tsx";
import {
    commandTakesQuery,
    formatShortcut,
    formatShortcutAccessible,
    getShortcutPlatform,
    KEYBOARD_SHORTCUTS,
    type KeyboardShortcutDefinition,
    SEARCH_QUICK_COMMANDS,
    type SearchQuickCommand,
    type ShortcutPlatform,
    type ShortcutScope,
} from "./shortcut-catalog.ts";

export interface ShortcutsSettingsProps {
    platform?: ShortcutPlatform;
}

interface ShortcutSectionConfig {
    id: ShortcutScope;
    title: string;
}

const SHORTCUT_SECTIONS: readonly ShortcutSectionConfig[] = [
    { id: "global", title: "全局" },
    { id: "search", title: "搜索" },
    { id: "ask", title: "AI" },
    { id: "documents", title: "笔记编辑" },
];

interface GroupedShortcutRow {
    key: string;
    action: string;
    context: string;
    description?: string;
    items: KeyboardShortcutDefinition[];
}

function groupSectionShortcuts(
    items: readonly KeyboardShortcutDefinition[],
): GroupedShortcutRow[] {
    const groups: GroupedShortcutRow[] = [];
    for (const item of items) {
        const existing = groups.find(
            (group) =>
                group.action === item.action && group.context === item.context,
        );
        if (existing) {
            existing.items.push(item);
            if (
                item.description &&
                (!existing.description ||
                    item.description.length > existing.description.length)
            ) {
                existing.description = item.description;
            }
        } else {
            groups.push({
                key: item.id,
                action: item.action,
                context: item.context,
                description: item.description,
                items: [item],
            });
        }
    }
    return groups;
}

function ShortcutRow({
    row,
    platform,
    showContext,
}: {
    row: GroupedShortcutRow;
    platform: ShortcutPlatform;
    showContext: boolean;
}) {
    const contextPrefix = showContext && row.context !== "全局"
        ? row.context
        : null;
    const description = contextPrefix
        ? (row.description
            ? `${contextPrefix} · ${row.description}`
            : contextPrefix)
        : row.description;
    return (
        <SettingsRow title={row.action} description={description}>
            <span className="settings-shortcut-keycap-group inline-flex items-center gap-2 shrink-0">
                {row.items.map((item, index) => (
                    <Fragment key={item.id}>
                        {index > 0 && (
                            <span
                                className="settings-shortcut-arg text-[var(--muted)]"
                                aria-hidden="true"
                            >
                                或
                            </span>
                        )}
                        <kbd
                            className="settings-shortcut-keycap inline-flex items-center justify-center min-w-[1.375rem] px-2 py-[var(--space-half)] rounded-[var(--radius-sm)] text-[var(--foreground)] font-mono font-medium tabular-nums whitespace-nowrap select-none"
                            aria-hidden="true"
                        >
                            {formatShortcut(item.binding, platform)}
                        </kbd>
                        <span className="sr-only">
                            快捷键：{formatShortcutAccessible(
                                item.binding,
                                platform,
                            )}
                        </span>
                    </Fragment>
                ))}
            </span>
        </SettingsRow>
    );
}

function CommandRow({ cmd }: { cmd: SearchQuickCommand }) {
    const takesQuery = commandTakesQuery(cmd);
    return (
        <SettingsRow title={cmd.action}>
            <span className="settings-shortcut-keycap-group inline-flex items-center gap-2 shrink-0">
                <kbd className="settings-shortcut-keycap inline-flex items-center justify-center min-w-[1.375rem] px-2 py-[var(--space-half)] rounded-[var(--radius-sm)] text-[var(--foreground)] font-mono font-medium tabular-nums whitespace-nowrap select-none" aria-hidden="true">
                    {cmd.prefix}
                </kbd>
                {takesQuery && (
                    <span className="settings-shortcut-arg text-[var(--muted)]" aria-hidden="true">
                        关键词
                    </span>
                )}
                <span className="sr-only">
                    {`快捷命令：${cmd.prefix}${takesQuery ? " 关键词" : ""}`}
                </span>
            </span>
        </SettingsRow>
    );
}

export function ShortcutsSettings(
    { platform: platformProp }: ShortcutsSettingsProps = {},
) {
    const platform: ShortcutPlatform = platformProp ?? getShortcutPlatform();

    return (
        <div className="settings-shortcuts w-full min-w-0" data-platform={platform}>
            {SHORTCUT_SECTIONS.map((section) => {
                const sectionItems = KEYBOARD_SHORTCUTS.filter(
                    (s: KeyboardShortcutDefinition) => s.section === section.id,
                );
                const rows = groupSectionShortcuts(sectionItems);
                const contexts = [...new Set(rows.map((r) => r.context))];
                const mixedContext = contexts.length > 1;
                return (
                    <SettingsGroup
                        key={section.id}
                        title={section.title}
                    >
                        {rows.map((row) => (
                            <ShortcutRow
                                key={row.key}
                                row={row}
                                platform={platform}
                                showContext={mixedContext}
                            />
                        ))}
                    </SettingsGroup>
                );
            })}

            <SettingsGroup title="快捷命令" footer="在主搜索框中输入 / 触发。">
                <div className="settings-commands-grid flex flex-col">
                    {SEARCH_QUICK_COMMANDS.map((cmd: SearchQuickCommand) => (
                        <CommandRow key={cmd.id} cmd={cmd} />
                    ))}
                </div>
            </SettingsGroup>
        </div>
    );
}
