import { type SubmitEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import {
    DOCUMENT_LOCK_PASSWORD_MAX_LENGTH,
    DOCUMENT_LOCK_PASSWORD_MIN_LENGTH,
    type DocumentDto,
    type DocumentLockStatusDto,
} from "@shared/documents.ts";
import { Button } from "../../components/ui/button.tsx";
import {
    Dialog,
    DialogBackdrop,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogPopup,
    DialogPortal,
    DialogTitle,
} from "../../components/ui/dialog.tsx";
import { Input } from "../../components/ui/input.tsx";
import { SecretInput } from "../../components/searcher/SecretInput.tsx";
import {
    FormField,
    FormFields,
    StatusBanner,
} from "../../components/searcher/semantic.tsx";
import { errorMessage, useAppState } from "../../app/state.tsx";
import { useDocumentReadOnly } from "./document-readonly.ts";
import { prepareTitleWrite } from "./document-title-write.ts";
import {
    fetchDocumentLockStatus,
    lockDocument,
    setupDocumentLockPassword,
    unlockDocumentPermanently,
} from "./document-lock-api.ts";

export type DocumentLockDialogMode = "lock" | "unlock-permanent";

export interface DocumentLockDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    mode: DocumentLockDialogMode;
    documentId: string;
    currentTitle: string | null;
    currentVersion?: number;
    onCompleted: (doc: DocumentDto) => void;
}

export function DocumentLockDialog({
    open,
    onOpenChange,
    mode,
    documentId,
    currentTitle,
    currentVersion,
    onCompleted,
}: DocumentLockDialogProps) {
    const [status, setStatus] = useState<DocumentLockStatusDto | null>(null);
    const [loadingStatus, setLoadingStatus] = useState(false);
    const [password, setPassword] = useState("");
    const [confirmPassword, setConfirmPassword] = useState("");
    const [titleDraft, setTitleDraft] = useState(currentTitle ?? "");
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState("");
    const inputRef = useRef<HTMLInputElement>(null);

    const { authSession } = useAppState();
    const readOnly = useDocumentReadOnly(authSession.userId ?? "", documentId);
    const needsTitleInput = mode === "lock" && !(currentTitle?.trim());

    const currentTitleRef = useCommittedRef(currentTitle);
    const generation = useRef(0);
    const mounted = useRef(false);
    useLayoutEffect(() => {
        generation.current++;
        mounted.current = true;
        setSubmitting(false);
        setStatus(null);
        return () => { mounted.current = false; };
    }, [open, documentId, mode, authSession]);

    useEffect(() => {
        if (!open) return;
        setPassword("");
        setConfirmPassword("");
        setTitleDraft(currentTitleRef.current ?? "");
        setError("");
        setLoadingStatus(true);
        const owner = generation.current;
        void fetchDocumentLockStatus({ force: true })
            .then((next) => {
                if (mounted.current && owner === generation.current) {
                    setStatus(next);
                    setLoadingStatus(false);
                }
            })
            .catch((err) => {
                if (mounted.current && owner === generation.current) {
                    setError(errorMessage(err));
                    setLoadingStatus(false);
                }
            });
    }, [open, documentId, mode, authSession, currentTitleRef]);

    useEffect(() => {
        if (open && status) inputRef.current?.focus();
    }, [open, status]);

    const needsSetup = mode === "lock" && status !== null && !status.hasPassword;
    const isSessionUnlockedForDoc = status !== null &&
        status.unlocked &&
        (status.autoLockPolicy !== "on_leave" ||
            status.unlockedDocumentId === documentId);
    const needsVerifyPassword = status !== null &&
        status.hasPassword &&
        !isSessionUnlockedForDoc;

    const handleClose = (nextOpen: boolean) => {
        if (!nextOpen && submitting) return;
        onOpenChange(nextOpen);
    };

    const handleSubmit = async (e: SubmitEvent<HTMLFormElement>) => {
        e.preventDefault();
        if (submitting || loadingStatus || !status) return;
        setError("");

        if (needsSetup) {
            if (
                password.length < DOCUMENT_LOCK_PASSWORD_MIN_LENGTH ||
                password.length > DOCUMENT_LOCK_PASSWORD_MAX_LENGTH
            ) {
                setError(
                    `密码长度须为 ${DOCUMENT_LOCK_PASSWORD_MIN_LENGTH}–${DOCUMENT_LOCK_PASSWORD_MAX_LENGTH} 位字符`,
                );
                return;
            }
            if (password !== confirmPassword) {
                setError("两次输入的密码不一致");
                return;
            }
        } else if (needsVerifyPassword && password.length === 0) {
            setError("请输入私密文档密码");
            return;
        }

        const owner = generation.current;
        // A layout change or grant transfer can remove the submitting row.
        // Switching targets in the same dialog still supersedes this operation.
        const canContinue = () => owner === generation.current && authSession.isCurrent();
        const active = () => mounted.current && canContinue();
        const onLeave = needsVerifyPassword && status.autoLockPolicy === "on_leave";
        setSubmitting(true);
        try {
            if (onLeave) {
                const accepted = await authSession.documentEvents.leaveBeforePassword(documentId);
                if (!accepted) {
                    if (active()) onOpenChange(false);
                    return;
                }
                if (!canContinue()) return;
            }
            if (mode === "lock") {
                const nextTitle = needsTitleInput ? titleDraft.trim() : "";
                const write = nextTitle
                    ? prepareTitleWrite(authSession, documentId)
                    : null;
                const verify = await authSession.documentEvents.prepareLock(documentId);
                if (!canContinue()) return;
                verify();
                if (needsSetup) {
                    await setupDocumentLockPassword({
                        password,
                        unlockSession: true,
                        documentId,
                    });
                    if (!canContinue()) return;
                }
                const lock = () => {
                    if (!canContinue()) throw new Error("文档已变化，请重新确认锁定");
                    const version = verify() ?? currentVersion;
                    if (currentVersion !== undefined && version !== currentVersion)
                        throw new Error("文档已变化，请重新确认锁定");
                    return lockDocument(documentId, {
                        ...(needsVerifyPassword ? { password } : {}),
                        ...(nextTitle ? { title: nextTitle } : {}),
                        ...(version !== undefined ? { version } : {}),
                    });
                };
                const doc = write ? await write(lock) : await lock();
                // Do not wait for SSE or a follow-up GET: the owner may close the editor now.
                if (!authSession.isCurrent()) return;
                authSession.documentEvents.publishRestriction(doc);
                if (!active()) return;
                onCompleted(doc);
                onOpenChange(false);
            } else {
                const doc = await unlockDocumentPermanently(
                    documentId, needsVerifyPassword ? { password } : {},
                );
                if (!authSession.isCurrent()) return;
                authSession.documentEvents.publishUnlock(doc);
                if (!active()) return;
                onCompleted(doc);
                onOpenChange(false);
            }
        } catch (err) {
            if (active()) setError(errorMessage(err));
        } finally {
            if (active()) setSubmitting(false);
        }
    };

    const heading = mode === "lock"
        ? (needsSetup ? "设置私密密码并锁定" : "锁定文档")
        : "取消锁定";

    const description = mode === "lock"
        ? "加密后正文与历史版本将受密码保护，且不会出现在全文搜索与 AI 引用中。"
        : "取消后正文与历史版本将还原为明文，并恢复全文搜索。";

    const encryptionUnavailable = status !== null && !status.encryptionAvailable;

    return (
        <Dialog open={open} onOpenChange={handleClose}>
            <DialogPortal>
                <DialogBackdrop />
                <DialogPopup
                    className="sm:max-w-md"
                    data-doc-lock-dialog={mode}
                >
                    <form onSubmit={handleSubmit} className="flex flex-col gap-4">
                        <DialogHeader>
                            <DialogTitle>{heading}</DialogTitle>
                            <DialogDescription>{description}</DialogDescription>
                        </DialogHeader>

                        {encryptionUnavailable && (
                            <StatusBanner tone="warning" role="alert">
                                服务器未配置加密密钥（ENCRYPTION_KEY），暂无法启用文档加密。
                            </StatusBanner>
                        )}

                        {error && (
                            <StatusBanner tone="error" role="alert">
                                {error}
                            </StatusBanner>
                        )}

                        <FormFields>
                            {needsTitleInput && (
                                <FormField label="列表展示标题">
                                    <Input
                                        value={titleDraft}
                                        onChange={(e) =>
                                            setTitleDraft(e.target.value)}
                                        placeholder="未填写则显示「无标题文档」"
                                        disabled={
                                            submitting ||
                                            loadingStatus ||
                                            readOnly
                                        }
                                        data-doc-lock-input="title"
                                    />
                                </FormField>
                            )}

                            {needsSetup && (
                                <>
                                    <FormField
                                        label="私密文档密码"
                                        hint={`${DOCUMENT_LOCK_PASSWORD_MIN_LENGTH}–${DOCUMENT_LOCK_PASSWORD_MAX_LENGTH} 位字符，全账号共用`}
                                    >
                                        <SecretInput
                                            ref={inputRef}
                                            value={password}
                                            onChange={(e) =>
                                                setPassword(e.target.value)}
                                            autoComplete="new-password"
                                            disabled={submitting ||
                                                encryptionUnavailable}
                                            data-doc-lock-input="new-password"
                                        />
                                    </FormField>
                                    <FormField label="确认密码">
                                        <SecretInput
                                            value={confirmPassword}
                                            onChange={(e) =>
                                                setConfirmPassword(
                                                    e.target.value,
                                                )}
                                            autoComplete="new-password"
                                            disabled={submitting ||
                                                encryptionUnavailable}
                                            data-doc-lock-input="confirm-password"
                                        />
                                    </FormField>
                                </>
                            )}

                            {needsVerifyPassword && (
                                <FormField label="私密文档密码">
                                    <SecretInput
                                        ref={inputRef}
                                        value={password}
                                        onChange={(e) =>
                                            setPassword(e.target.value)}
                                        autoComplete="current-password"
                                        disabled={submitting ||
                                            encryptionUnavailable}
                                        data-doc-lock-input="password"
                                    />
                                </FormField>
                            )}
                        </FormFields>

                        <DialogFooter>
                            <Button
                                type="button"
                                variant="outline"
                                onClick={() => handleClose(false)}
                                disabled={submitting}
                            >
                                取消
                            </Button>
                            <Button
                                type="submit"
                                variant="default"
                                disabled={submitting ||
                                    loadingStatus ||
                                    encryptionUnavailable ||
                                    !status}
                                data-doc-lock-action="confirm"
                            >
                                {submitting
                                    ? "处理中…"
                                    : (mode === "lock" ? "锁定" : "取消锁定")}
                            </Button>
                        </DialogFooter>
                    </form>
                </DialogPopup>
            </DialogPortal>
        </Dialog>
    );
}
