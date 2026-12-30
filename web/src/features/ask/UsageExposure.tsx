import { useEffect, useState } from "react";
import type { AiProviderDto } from "@shared/ai/types.ts";
import type { UsageLimits, UsageReport } from "@shared/ai/tasks.ts";
import { SettingsRow, StatusBanner } from "../../components/searcher/semantic.tsx";
import { api } from "../../lib/api.ts";
import { errorMessage } from "../../app/state.tsx";
import { amount } from "./usage-display.ts";

type Exposure = Pick<UsageReport, "affectedModels" | "outstanding" | "holds">;

export function UsageExposure({ data, personal }: { data: Exposure; personal: boolean }) {
    return (
        <SettingsRow
            title={`受影响模型 ${data.affectedModels.length} 个 · 累计未回执 ${data.outstanding} 次`}
            description={
                <div className="[overflow-wrap:anywhere]">
                    {data.affectedModels.map((m) => (
                        <p key={JSON.stringify([m.providerId, m.modelId])}>
                            {m.providerName && `${m.providerName} · `}{m.providerId} / {m.modelId}
                        </p>
                    ))}
                    {data.holds.map((hold) => (
                        <p key={hold.currency}>{personal ? "个人" : "共享"}累计预占 {amount(hold.reservedMicros)} {hold.currency}</p>
                    ))}
                    {personal && <p>个人限制不会解除共享服务商或系统的预占和限额。</p>}
                </div>
            }
        />
    );
}

type SharedReport = {
    limits: UsageLimits;
    exposure: Exposure & { reason: string | null };
};

function SharedScope({ owner, scope, title }: { owner: string; scope: string; title: string }) {
    const [open, setOpen] = useState(false);
    const [report, setReport] = useState<SharedReport>();
    const [error, setError] = useState("");
    useEffect(() => {
        if (!open) return;
        const controller = new AbortController();
        const { signal } = controller;
        void api<SharedReport>(`/api/ai/usage/${scope}`, { expectedUserId: owner, signal, cache: "no-store" })
            .then((value) => { if (!signal.aborted) setReport(value); })
            .catch((e) => { if (!signal.aborted) setError(errorMessage(e)); });
        return () => controller.abort();
    }, [scope, owner, open]);
    return (
        <details className="px-4 py-2" onToggle={(event) => {
            setOpen(event.currentTarget.open);
            setReport(undefined);
            setError("");
        }}>
            <summary className="min-h-11 cursor-pointer py-2 [overflow-wrap:anywhere]">{title}</summary>
            {error && <StatusBanner open tone="error">{error}。重新展开可重试。</StatusBanner>}
            {open && !report && !error && <SettingsRow title="正在加载共享限额…" />}
            {report && (
                <>
                    <SettingsRow
                        title={report.limits.maxCostMicros == null
                            ? "未设置金额上限"
                            : `累计费用上限 ${amount(report.limits.maxCostMicros)} ${report.limits.currency}`}
                        description={
                            <>
                                <p>累计调用 {report.limits.maxCalls} 次 · 图片 {report.limits.maxImages} 张 · 时长 {report.limits.maxDurationMs / 1000} 秒 · 并发 {report.limits.maxConcurrent}</p>
                                {report.limits.maxCostMicros != null && <p>无法确定费用上界或币种不一致时阻止派发。未核实的预占不会自动释放。</p>}
                                {report.exposure.reason && <p>{report.exposure.reason}</p>}
                            </>
                        }
                    />
                    <UsageExposure data={report.exposure} personal={false} />
                </>
            )}
        </details>
    );
}

export function SharedUsage({ providers, owner }: {
    providers: Pick<AiProviderDto, "id" | "name" | "scope">[];
    owner: string;
}) {
    return (
        <details className="px-4 py-2">
            <summary className="min-h-11 cursor-pointer py-2">系统与共享服务商限额</summary>
            <SharedScope owner={owner} scope="system" title="系统总限额" />
            {providers.filter((provider) => provider.scope === "system").map((provider) => (
                <SharedScope owner={owner} key={provider.id} scope={`provider:${encodeURIComponent(provider.id)}`} title={`${provider.name} · ${provider.id}`} />
            ))}
        </details>
    );
}
