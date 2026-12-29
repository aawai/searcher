import { useState } from "react";
import { Button } from "../../components/ui/button.tsx";
import {
    importConflicts,
    type DocumentImportChoice,
    type DocumentImportItem,
    type DocumentImportPreview,
} from "@shared/document-import.ts";
import {
    NativeSelect,
    NativeSelectOption,
} from "../../components/ui/native-select.tsx";
import { DocumentDifference } from "../documents/DocumentDifference.tsx";
import { useDocumentReadOnly } from "../documents/document-readonly.ts";

const manifestText = {
    valid: "清单已校验，按原始标题与目录还原。",
    absent: "未找到清单。保留 Markdown 首行和原有附件小节。",
    invalid: "清单与文件不符。可修复后重新选择，或按普通 Markdown 预览。",
    ignored: "已忽略清单。保留 Markdown 首行和原有附件小节。",
};
const statusText = {
    ready: "待迁入",
    success: "已迁入",
    failed: "未迁入",
    skipped: "跳过",
};

function UpdateReview({
    review,
}: {
    review: NonNullable<DocumentImportItem["review"]>;
}) {
    const { before, after } = review;
    const oldIds = new Set(before.assets.map((file) => file.id));
    const newIds = new Set(after.assets.map((file) => file.id));
    const removed = before.assets.filter((file) => !newIds.has(file.id));
    const added = after.assets.filter((file) => !oldIds.has(file.id));
    const kept = before.assets.length - removed.length;
    return (
        <div className="min-w-0 space-y-1 py-2">
            {before.title !== after.title && (
                <p>
                    标题：{before.title || "无标题"} → {after.title || "无标题"}
                </p>
            )}
            {before.body === after.body ? (
                <p>映射后正文不变</p>
            ) : (
                <>
                    <p>正文差异：删除线为原文，下划线为迁入后的内容。</p>
                    <div
                        className="max-h-60 overflow-y-auto"
                        tabIndex={0}
                        role="region"
                        aria-label="映射后的正文差异"
                    >
                        <DocumentDifference
                            from={before.body}
                            to={after.body}
                        />
                    </div>
                </>
            )}
            <p>
                附件：保留 {kept}，新增 {added.length}，移出当前文档{" "}
                {removed.length}
            </p>
            {removed.map((file) => (
                <p key={file.id}>
                    移出：{file.name}（{file.bytes} 字节）
                </p>
            ))}
            {added.map((file) => (
                <p key={file.id}>
                    新增：{file.name}（{file.bytes} 字节）
                </p>
            ))}
        </div>
    );
}

function OverwriteOption({
    userId,
    conflict,
}: {
    userId: string;
    conflict: DocumentImportItem["conflicts"][number];
}) {
    const locked = useDocumentReadOnly(userId, conflict.id);
    return (
        <NativeSelectOption
            value={"overwrite:" + conflict.id}
            disabled={locked}
        >
            更新《{conflict.title || "无标题"}》版本 {conflict.version} ·{" "}
            {conflict.id}
            {locked ? "（只读）" : ""}
        </NativeSelectOption>
    );
}

export function ImportReport({
    preview,
    choices,
    userId,
    disabled,
    reviewable,
    onChange,
}: {
    preview: DocumentImportPreview;
    choices: Map<string, DocumentImportChoice>;
    userId: string;
    disabled: boolean;
    reviewable: boolean;
    onChange: (choice: DocumentImportChoice) => void;
}) {
    const [page, setPage] = useState<{ path: string; offset: number }>();
    const counts = { success: 0, skipped: 0, ready: 0, failed: 0 };
    for (const item of preview.items) counts[item.status]++;
    return (
        <div className="space-y-2">
            <p>{manifestText[preview.manifest]}</p>
            {preview.warnings.map((warning, i) => (
                <p key={i}>{warning}</p>
            ))}
            <p role="status" className="font-medium">
                已迁入 {counts.success} · 待迁入 {counts.ready} · 跳过{" "}
                {counts.skipped} · 未迁入 {counts.failed}
            </p>
            <p>
                目标：{preview.notebookPath || "根目录"}
                。同组文档一起提交，依赖缺失时暂停。
            </p>
            <ul className="divide-y divide-[var(--border)]">
                {preview.items.map((item) => {
                    const choice = choices.get(item.path) ?? item;
                    const success = item.status === "success";
                    const offset = page?.path === item.path ? page.offset : 0;
                    const limit = offset ? 30 : 3;
                    const conflicts: DocumentImportItem["conflicts"] = [];
                    let more = false;
                    let index = 0;
                    let selected = choice.action === "overwrite" ? choice.targetId : undefined;
                    if (!success) {
                        for (const conflict of importConflicts(preview, item)) {
                            const visible = index >= offset && index < offset + limit;
                            if (visible || conflict.id === selected) conflicts.push(conflict);
                            if (conflict.id === selected) selected = undefined;
                            if (index++ >= offset + limit) more = true;
                            if (more && !selected) break;
                        }
                    }
                    return (
                        <li key={item.path} className="grid min-w-0 gap-1 py-3">
                            <strong>
                                {item.path} · {statusText[item.status]}
                            </strong>
                            <p>
                                {item.directory || "根目录"} / {item.title}
                                {item.emptyTitle && "（原始标题为空）"} · 附件{" "}
                                {item.attachments} · 第 {item.group} 组
                            </p>
                            {item.dependencies.length > 0 && (
                                <p>依赖：{item.dependencies.join("、")}</p>
                            )}
                            {item.message && <p>{item.message}</p>}
                            {success ? (
                                <p>
                                    目标文档：{item.targetId} · 版本{" "}
                                    {item.version}
                                </p>
                            ) : (
                                <>
                                    {conflicts.map((conflict) => (
                                        <p key={conflict.id}>
                                            《{conflict.title || "无标题"}》版本{" "}
                                            {conflict.version} ·{" "}
                                            {conflict.sameBody
                                                ? conflict.title === item.title
                                                    ? "同名同内容"
                                                    : "内容相同，标题不同"
                                                : "同名，内容不同"}{" "}
                                            · {conflict.id}
                                        </p>
                                    ))}
                                    {(offset > 0 || more) && (
                                        <div className="flex flex-wrap gap-2">
                                            {offset > 0 && (
                                                <Button size="sm" onClick={() => setPage({
                                                    path: item.path, offset: Math.max(0, offset - 30),
                                                })}>
                                                    上一页冲突文档
                                                </Button>
                                            )}
                                            {more && (
                                                <Button size="sm" onClick={() => setPage({
                                                    path: item.path, offset: offset + limit,
                                                })}>
                                                    下一页冲突文档
                                                </Button>
                                            )}
                                        </div>
                                    )}
                                    {reviewable &&
                                        item.review &&
                                        choice.action === "overwrite" &&
                                        choice.targetId === item.targetId && (
                                            <UpdateReview
                                                review={item.review}
                                            />
                                        )}
                                    <NativeSelect
                                        className="min-w-0"
                                        aria-label={`${item.path} 的处理方式`}
                                        disabled={disabled}
                                        value={
                                            choice.action === "overwrite"
                                                ? `overwrite:${choice.targetId}`
                                                : choice.action
                                        }
                                        onChange={(event) => {
                                            const value = event.target.value;
                                            onChange(
                                                value === "skip" ||
                                                    value === "create"
                                                    ? {
                                                          path: item.path,
                                                          action: value,
                                                      }
                                                    : {
                                                          path: item.path,
                                                          action: "overwrite",
                                                          targetId: value.slice(
                                                              "overwrite:"
                                                                  .length,
                                                          ),
                                                      },
                                            );
                                        }}
                                    >
                                        <NativeSelectOption value="create">
                                            {conflicts.length
                                                ? "另存为新文档"
                                                : "新建文档"}
                                        </NativeSelectOption>
                                        <NativeSelectOption value="skip">
                                            跳过
                                        </NativeSelectOption>
                                        {conflicts.map((conflict) => (
                                            <OverwriteOption
                                                key={conflict.id}
                                                userId={userId}
                                                conflict={conflict}
                                            />
                                        ))}
                                    </NativeSelect>
                                </>
                            )}
                        </li>
                    );
                })}
            </ul>
        </div>
    );
}
