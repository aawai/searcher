import { useLayoutEffect, useRef, useState } from "react";
import { comparisonModes, type ComparisonAnswer } from "@shared/ai/comparison.ts";
import type { AiModelDto } from "@shared/ai/types.ts";
import { Button } from "../../components/ui/button.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger } from "../../components/ui/select.tsx";
import { ReadOnlyAnswer } from "./ReadOnlyAnswer.tsx";

interface ReaderProps {
    answers: ComparisonAnswer[];
    models: readonly AiModelDto[];
    readingLeaf?: string | null;
    onContinue: (id: string) => void;
    positions: Map<string, number>;
    pair: string[];
    onPair: (ids: string[]) => void;
}

export function answerIdentity(answer: ComparisonAnswer, models: readonly AiModelDto[]) {
    const model = models.find((m) => m.providerId === answer.providerId && m.modelId === answer.modelId);
    const name = model?.displayName || answer.modelId || "未知模型";
    const provider = model?.providerName || answer.providerName || "原服务商";
    return `${name} · ${provider}`;
}

function AnswerBody({ answer, number, answers, positions }: Pick<ReaderProps, "answers" | "positions"> & {
    answer: ComparisonAnswer;
    number: number;
}) {
    const ref = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const node = ref.current!;
        node.scrollTop = positions.get(answer.id) ?? 0;
        return () => { positions.set(answer.id, node.scrollTop); };
    }, [answer.id, positions]);
    return (
        <div ref={ref} className="comparison-body" data-comparison-body="" tabIndex={0}
            role="region" aria-label={`回答 ${number} 正文`}>
            <ReadOnlyAnswer content={answer.text} />
            <details>
                <summary className="touch-target" data-hit-axis="y">回答详情</summary>
                <p>服务商：{answer.providerName ?? "原服务商"}</p>
                <p>模型标识：{answer.modelId ?? "未知模型"}</p>
                <p>输入 {answer.inputTokens ?? "未知"} / 输出 {answer.outputTokens ?? "未知"} Token</p>
                {!!answer.used?.length && (
                    <p>引用顺序：{answer.used.map((id) => {
                        const index = answers.findIndex((a) => a.id === id);
                        return index < 0 ? "不可用" : `回答 ${index + 1}`;
                    }).join("、")}</p>
                )}
            </details>
        </div>
    );
}

export function ComparisonReader({ answers, models, readingLeaf, onContinue, positions, pair, onPair }: ReaderProps) {
    const root = useRef<HTMLDivElement>(null);
    const [narrow, setNarrow] = useState(false);
    useLayoutEffect(() => {
        const observer = new ResizeObserver(([entry]) => setNarrow(entry.contentRect.width < 680));
        observer.observe(root.current!);
        return () => observer.disconnect();
    }, []);
    const items = answers.map((answer, i) => ({
        value: answer.id,
        label: `回答 ${i + 1} · ${answerIdentity(answer, models)}`,
    }));
    // Snapshots are oldest first. Keep explicit choices by ID as more answers arrive.
    const visible = pair.filter((id) => items.some((item) => item.value === id));
    for (let i = answers.length - 1; i >= 0 && visible.length < 2; i--) {
        const id = answers[i]!.id;
        if (!visible.includes(id)) visible.push(id);
    }
    if (!pair.length) visible.reverse();
    return (
        <div ref={root} className="comparison-answers">
            {visible.slice(0, narrow ? 1 : 2).map((id, slot) => {
                const index = answers.findIndex((answer) => answer.id === id);
                const answer = answers[index]!;
                const label = items[index]!.label;
                return (
                    <article key={slot} data-comparison-answer={id} aria-label={label}>
                        <header>
                            {items.length > 1 ? (
                                <Select items={items} value={id} onValueChange={(choice) => {
                                    if (choice) onPair(visible.map((other, i) =>
                                        i === slot ? choice : other === choice ? id : other));
                                }}>
                                    <SelectTrigger className="touch-target" data-hit-axis="y" data-ask-compare-slot={slot}
                                        aria-label={`${narrow ? "切换" : slot ? "右栏" : "左栏"}回答：${label}`}>
                                        {label}
                                    </SelectTrigger>
                                    <SelectContent>
                                        {items.map((item) => (
                                            <SelectItem key={item.value} value={item.value} data-ask-compare-select={item.value}>
                                                {item.label}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            ) : <strong>{label}</strong>}
                            <div className="comparison-actions">
                                <span>{answer.mode ? comparisonModes[answer.mode] : "对话回答"}
                                    {readingLeaf === id && " · 已选继续"}</span>
                                <Button data-ask-action="compare-continue" aria-label={`沿此回答继续：回答 ${index + 1}`}
                                    onClick={() => onContinue(id)}>沿此回答继续</Button>
                            </div>
                            {!!answer.missing?.length && <p className="comparison-risk">缺席：{answer.missing.join("、")}</p>}
                        </header>
                        <AnswerBody key={id} answer={answer} number={index + 1} answers={answers} positions={positions} />
                    </article>
                );
            })}
        </div>
    );
}
