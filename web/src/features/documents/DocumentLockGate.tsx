import { type SubmitEvent, useEffect, useRef, useState } from "react";
import { Lock } from "lucide-react";
import { LOCKED_DOCUMENT_FALLBACK_TITLE } from "@shared/documents.ts";
import { Button } from "../../components/ui/button.tsx";
import { SecretInput } from "../../components/searcher/SecretInput.tsx";
import { StatusBanner } from "../../components/searcher/semantic.tsx";
import { errorMessage } from "../../app/state.tsx";
import { unlockDocumentLockSession } from "./document-lock-api.ts";

export interface DocumentLockGateProps {
    documentId: string;
    displayTitle: string;
    verifyGrant: (authorize: () => Promise<unknown>) => Promise<void>;
    autoFocus?: boolean;
}

export function DocumentLockGate({
    documentId,
    displayTitle,
    verifyGrant,
    autoFocus = true,
}: DocumentLockGateProps) {
    const [password, setPassword] = useState("");
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState("");
    const inputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        setPassword("");
        setError("");
        if (autoFocus) {
            inputRef.current?.focus();
        }
    }, [documentId, autoFocus]);

    const handleSubmit = async (e: SubmitEvent<HTMLFormElement>) => {
        e.preventDefault();
        if (submitting) return;
        const trimmed = password;
        if (!trimmed) {
            setError("请输入私密文档密码");
            inputRef.current?.focus();
            return;
        }
        setSubmitting(true);
        setError("");
        try {
            await verifyGrant(() => unlockDocumentLockSession({
                password: trimmed,
                documentId,
            }));
            setPassword("");
        } catch (err) {
            setError(errorMessage(err));
            inputRef.current?.focus();
        } finally {
            setSubmitting(false);
        }
    };

    const heading = displayTitle.trim() || LOCKED_DOCUMENT_FALLBACK_TITLE;

    return (
        <div
            className="document-lock-gate flex min-h-0 flex-1 items-center justify-center p-6"
            data-doc-lock-gate="true"
        >
            <form
                onSubmit={handleSubmit}
                className="flex w-full max-w-sm flex-col gap-4 rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] p-6 shadow-[var(--shadow-l2)]"
            >
                <div className="flex flex-col items-center gap-2 text-center">
                    <div
                        className="flex size-11 items-center justify-center rounded-full bg-[var(--surface-chip)] text-[var(--muted)]"
                        aria-hidden="true"
                    >
                        <Lock className="size-5" />
                    </div>
                    <h2 className="m-0 max-w-full truncate text-[length:var(--font-title-size)] font-semibold text-[var(--foreground)]">
                        {heading}
                    </h2>
                    <p className="m-0 text-[length:var(--font-metadata-size)] text-[var(--muted)]">
                        输入私密文档密码后查看
                    </p>
                </div>

                {error && (
                    <StatusBanner tone="error" role="alert">
                        {error}
                    </StatusBanner>
                )}

                <div className="flex flex-col gap-3">
                    <SecretInput
                        ref={inputRef}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="私密文档密码"
                        aria-label="私密文档密码"
                        autoComplete="current-password"
                        disabled={submitting}
                        data-doc-lock-input="password"
                    />
                    <Button
                        type="submit"
                        variant="default"
                        disabled={submitting || password.length === 0}
                        data-doc-lock-action="unlock"
                    >
                        {submitting ? "解锁中…" : "解锁"}
                    </Button>
                </div>
            </form>
        </div>
    );
}
