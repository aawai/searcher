import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { type AccentPreference, ACCENTS } from "@shared/contracts.ts";
import { type Appearance, useAppearance } from "../app/state.tsx";
import { applyResolvedTheme, resolveTheme } from "../design-system/theme.ts";
import { ThemeChoices } from "../components/searcher/ThemeChoices.tsx";

import { Button } from "../components/ui/button.tsx";
import { Input } from "../components/ui/input.tsx";
import { Textarea } from "../components/ui/textarea.tsx";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "../components/ui/select.tsx";
import { Slider } from "../components/ui/slider.tsx";
import { Switch } from "../components/ui/switch.tsx";
import { RadioGroup, RadioGroupItem } from "../components/ui/radio-group.tsx";
import {
    Tabs,
    TabsContent,
    TabsList,
    TabsTrigger,
} from "../components/ui/tabs.tsx";
import { Badge } from "../components/ui/badge.tsx";
import {
    Dialog,
    DialogClose,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from "../components/ui/dialog.tsx";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
    AlertDialogTrigger,
} from "../components/ui/alert-dialog.tsx";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "../components/ui/dropdown-menu.tsx";
import {
    Popover,
    PopoverClose,
    PopoverContent,
    PopoverDescription,
    PopoverTitle,
    PopoverTrigger,
} from "../components/ui/popover.tsx";
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from "../components/ui/tooltip.tsx";
import { PageHeader } from "../components/searcher/PageHeader.tsx";
import { PageShell } from "../components/searcher/PageShell.tsx";
import {
    Section,
    SettingsGroup,
    SettingsRow,
    UndoToast,
} from "../components/searcher/semantic.tsx";
import "./design-lab.css";

const GLASS_TIERS = [
    ["off", "关闭"],
    ["soft", "雾面"],
    ["regular", "磨砂"],
    ["clear", "通透"],
] as const;

const COLOR_ROLES: readonly [label: string, token: string][] = [
    ["背景", "--background"],
    ["表面", "--surface-solid"],
    ["柔和表面", "--surface-soft"],
    ["前景", "--foreground"],
    ["次要", "--muted"],
    ["边框", "--border"],
    ["强调", "--accent"],
    ["危险", "--danger"],
];

const RADII: readonly [label: string, token: string][] = [
    ["控件", "--control-radius"],
    ["输入", "--radius-input"],
    ["面板", "--radius-sheet"],
];

const FIELD_STATES = [
    { state: "rest", label: "静止" },
    { state: "hover", label: "悬停" },
    { state: "focus", label: "聚焦" },
    { state: "invalid", label: "无效" },
    { state: "disabled", label: "禁用" },
] as const;

function FieldStates({ surface }: { surface: string }) {
    return (
        <div className="design-lab-field-states grid gap-3 w-full">
            {FIELD_STATES.map(({ state, label }) => (
                <label
                    key={state}
                    className="design-lab-field-state grid gap-1 text-[var(--muted)]"
                    data-state={state}
                >
                    <span>{label}</span>
                    <Input
                        aria-label={`${surface}：${label}`}
                        placeholder="输入名称"
                        aria-invalid={state === "invalid" || undefined}
                        disabled={state === "disabled"}
                    />
                </label>
            ))}
        </div>
    );
}

export function DesignLab() {
    const { appearance: saved } = useAppearance();
    // Local preview only: theme and accent are restored on unmount.
    const [theme, setTheme] = useState<Appearance["theme"]>(saved.theme);
    const [accent, setAccent] = useState<AccentPreference>(saved.accent);
    const [view, setView] = useState("day");
    const [enabled, setEnabled] = useState(true);
    const [level, setLevel] = useState(40);
    const [engine, setEngine] = useState("bing");
    const [draft, setDraft] = useState("");
    const [toastOpen, setToastOpen] = useState(false);

    useEffect(() => {
        const root = document.documentElement;
        const original = {
            theme: root.dataset.theme,
            contrast: root.dataset.contrast,
            accent: root.dataset.accent,
        };
        return () => {
            for (const [key, value] of Object.entries(original)) {
                if (value === undefined) delete root.dataset[key];
                else root.dataset[key] = value;
            }
        };
    }, []);

    useEffect(() => {
        const root = document.documentElement;
        applyResolvedTheme(
            root,
            resolveTheme(
                theme,
                matchMedia("(prefers-color-scheme: dark)").matches,
            ),
        );
        root.dataset.accent = accent;
    }, [theme, accent]);

    return (
        <PageShell archetype="workbench" className="design-lab-page flex flex-col gap-6 min-w-0">
            <PageHeader title="设计实验室" />
            <Section title="交互原型">
                <Link to="/design-lab/omnibox">统一输入框</Link>
                <Link to="/design-lab/motion">共享元素动效实验</Link>
                <Link to="/design-lab/accent">壁纸取色</Link>
                <Link to="/design-lab/palette">中性色与浅染</Link>
                <Link to="/design-lab/illustrations">系统插画</Link>
            </Section>

            <Section title="首页构图：36dvh（现行） / 31dvh 对比">
                <p>
                    真实首页，1440×900 画布（--search-height: 50px，现行纵向锚点
                    36dvh / 偏移 -76px），统一缩放至
                    40%，窄屏可在预览内横向滚动；仅在此预览覆盖纵向锚点，不保存偏好。
                </p>
                {[36, 31].map((anchor) => (
                    <div className="design-lab-composition" key={anchor}>
                        <p>
                            搜索框中心{" "}
                            {anchor}dvh{anchor === 36 ? "（现行）" : ""}
                        </p>
                        <div
                            className="design-lab-composition-scroll w-full overflow-x-auto"
                            role="region"
                            aria-label={`首页锚点 ${anchor}dvh 构图预览`}
                            tabIndex={0}
                        >
                            <div className="design-lab-composition-viewport overflow-hidden">
                                <iframe
                                    title={`首页锚点 ${anchor}dvh`}
                                    src="/"
                                    onLoad={(event) => {
                                        event.currentTarget.contentDocument
                                            ?.documentElement.style.setProperty(
                                                "--home-hero-inset",
                                                `max(76px, calc(${anchor}dvh - 76px))`,
                                            );
                                    }}
                                />
                            </div>
                        </div>
                    </div>
                ))}
            </Section>

            <Section title="颜色">
                <div className="design-lab-swatches grid gap-3">
                    {COLOR_ROLES.map(([label, token]) => (
                        <div className="design-lab-swatch flex flex-col gap-2" key={token}>
                            <span
                                className="design-lab-swatch-chip block"
                                data-token={token}
                                aria-hidden="true"
                            />
                            <span>{label}</span>
                        </div>
                    ))}
                </div>
            </Section>

            <Section title="字号">
                <div className="design-lab-type flex flex-col gap-2 text-[var(--foreground)] [&_p]:m-0">
                    <p className="design-lab-type-page font-semibold">页面标题 22</p>
                    <p className="design-lab-type-title font-semibold">标题 16</p>
                    <p className="design-lab-type-body">正文 14</p>
                    <p className="design-lab-type-metadata">辅助 12</p>
                </div>
            </Section>

            <Section title="圆角">
                <div className="design-lab-radii flex flex-wrap gap-4">
                    {RADII.map(([label, token]) => (
                        <div className="design-lab-radius flex flex-col items-start gap-2" key={token}>
                            <span
                                className="design-lab-radius-chip block"
                                data-token={token}
                                aria-hidden="true"
                            />
                            <span>{label}</span>
                        </div>
                    ))}
                </div>
            </Section>

            <Section title="材质">
                <div
                    className="design-lab-wallpaper grid gap-3 p-4"
                    data-testid="design-lab-glass-fixture"
                >
                    {GLASS_TIERS.map(([tier, label]) => (
                        <div
                            className="design-lab-glass-tier flex flex-col gap-3"
                            data-glass={tier}
                            key={tier}
                        >
                            <div className="design-lab-material flex items-center justify-center text-[var(--foreground)]">
                                <span>{label} · 常规</span>
                            </div>
                            <div className="design-lab-material design-lab-material-thick flex items-center justify-center text-[var(--foreground)]">
                                <span>{label} · 厚</span>
                            </div>
                        </div>
                    ))}
                </div>
            </Section>

            <Section title="按钮">
                <div className="design-lab-row flex flex-wrap items-center gap-3">
                    <Button variant="default">主操作</Button>
                    <Button>安全默认（省略 variant）</Button>
                    <Button variant="outline">次要</Button>
                    <Button variant="ghost">幽灵</Button>
                    <Button variant="link">链接</Button>
                    <Button variant="content">内容入口</Button>
                    <Button variant="destructive">危险操作</Button>
                    <Button disabled>禁用</Button>
                </div>
                <p>
                    default 为 primary；outline 为 subtle（安全默认）；ghost /
                    link / content / destructive
                    分别为幽灵、链接、内容入口与危险操作。
                    危险按钮在普通页面使用 10% 浅红底色、24%
                    红描边与危险文字色，仅在确认对话框内使用实心危险色填充。
                </p>
                <div className="design-lab-row flex flex-wrap items-center gap-3">
                    <Button size="sm">小号</Button>
                    <Button size="sm" variant="outline">小号次要</Button>
                    <Button size="icon" variant="ghost" aria-label="更多">
                        ···
                    </Button>
                </div>
            </Section>

            <Section title="文本字段">
                <p>
                    细边框独立字段在白色对话框、分组列表与画布三类容器上的五态；悬停与聚焦为静态示意，其余为真实状态。
                </p>
                <div
                    className="design-lab-field-surface p-4 rounded-[var(--radius)]"
                    data-surface="dialog"
                >
                    <FieldStates surface="对话框" />
                </div>
                <SettingsGroup title="分组列表">
                    <SettingsRow
                        title="独立字段"
                        className="settings-row--vertical"
                    >
                        <FieldStates surface="分组列表" />
                    </SettingsRow>
                    <SettingsRow title="行内输入">
                        <Input
                            aria-label="行内输入"
                            placeholder="未设置"
                        />
                    </SettingsRow>
                </SettingsGroup>
                <div
                    className="design-lab-field-surface p-4 rounded-[var(--radius)]"
                    data-surface="canvas"
                >
                    <FieldStates surface="画布" />
                </div>
                <div className="design-lab-form grid gap-3">
                    <Input
                        variant="search"
                        aria-label="搜索"
                        placeholder="搜索笔记"
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                    />
                    <Select
                        items={[
                            { value: "bing", label: "必应" },
                            { value: "google", label: "谷歌" },
                        ]}
                        value={engine}
                        onValueChange={(next) => {
                            if (next !== null) setEngine(next);
                        }}
                    >
                        <SelectTrigger aria-label="默认引擎">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value="bing">必应</SelectItem>
                            <SelectItem value="google">谷歌</SelectItem>
                        </SelectContent>
                    </Select>
                    <Textarea
                        aria-label="系统指令"
                        placeholder="例如：回答时先给结论"
                    />
                </div>
            </Section>

            <Section title="选择与切换">
                <div className="design-lab-row flex flex-wrap items-center gap-3">
                    <RadioGroup
                        variant="segmented"
                        aria-label="视图"
                        value={view}
                        onValueChange={(next) => setView(String(next))}
                    >
                        <RadioGroupItem value="day">日</RadioGroupItem>
                        <RadioGroupItem value="week">周</RadioGroupItem>
                        <RadioGroupItem value="month">月</RadioGroupItem>
                    </RadioGroup>
                    <Switch
                        aria-label="显示缩略图"
                        checked={enabled}
                        onCheckedChange={setEnabled}
                    />
                    <div className="design-lab-slider">
                        <Slider
                            aria-label="透明度"
                            min={0}
                            max={100}
                            value={level}
                            onValueChange={(next) =>
                                setLevel(Array.isArray(next) ? next[0] : next)}
                        />
                    </div>
                </div>
                <div className="design-lab-row flex flex-wrap items-center gap-3">
                    <RadioGroup
                        variant="swatch"
                        aria-label="强调色"
                        value={accent}
                        onValueChange={(next) =>
                            setAccent(next as AccentPreference)}
                    >
                        {ACCENTS.map((item) => (
                            <RadioGroupItem
                                key={item.id}
                                value={item.id}
                                aria-label={item.label}
                            >
                                <span
                                    className="design-lab-swatch-dot block w-4 h-4 rounded-[var(--radius-pill)] bg-[var(--accent)]"
                                    data-accent={item.id}
                                    aria-hidden="true"
                                />
                            </RadioGroupItem>
                        ))}
                    </RadioGroup>
                    <ThemeChoices value={theme} onValueChange={setTheme} />
                </div>
            </Section>

            <Section title="标签页">
                <Tabs defaultValue="general">
                    <TabsList>
                        <TabsTrigger value="general">通用</TabsTrigger>
                        <TabsTrigger value="sync">同步</TabsTrigger>
                    </TabsList>
                    <TabsContent value="general">
                        <p className="design-lab-type-body">通用内容</p>
                    </TabsContent>
                    <TabsContent value="sync">
                        <p className="design-lab-type-body">同步内容</p>
                    </TabsContent>
                </Tabs>
                <div className="design-lab-row flex flex-wrap items-center gap-3">
                    <Badge>默认</Badge>
                    <Badge variant="secondary">次要</Badge>
                    <Badge variant="destructive">危险</Badge>
                </div>
            </Section>

            <Section title="浮层">
                <div className="design-lab-row flex flex-wrap items-center gap-3">
                    <Dialog>
                        <DialogTrigger render={<Button variant="outline" />}>
                            对话框
                        </DialogTrigger>
                        <DialogContent>
                            <DialogHeader>
                                <DialogTitle>重命名</DialogTitle>
                                <DialogDescription>
                                    输入新的名称。
                                </DialogDescription>
                            </DialogHeader>
                            <DialogFooter>
                                <DialogClose
                                    render={<Button variant="ghost" />}
                                >
                                    取消
                                </DialogClose>
                                <Button>保存</Button>
                            </DialogFooter>
                        </DialogContent>
                    </Dialog>

                    <AlertDialog>
                        <AlertDialogTrigger
                            render={<Button variant="destructive" />}
                        >
                            确认删除
                        </AlertDialogTrigger>
                        <AlertDialogContent>
                            <AlertDialogHeader>
                                <AlertDialogTitle>删除此项？</AlertDialogTitle>
                                <AlertDialogDescription>
                                    删除后无法恢复。
                                </AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogFooter>
                                <AlertDialogCancel>取消</AlertDialogCancel>
                                <AlertDialogAction>删除</AlertDialogAction>
                            </AlertDialogFooter>
                        </AlertDialogContent>
                    </AlertDialog>

                    <DropdownMenu>
                        <DropdownMenuTrigger
                            render={<Button variant="outline" />}
                        >
                            更多
                        </DropdownMenuTrigger>
                        <DropdownMenuContent>
                            <DropdownMenuItem>重命名</DropdownMenuItem>
                            <DropdownMenuItem>复制链接</DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem variant="destructive">
                                删除
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>

                    <Popover>
                        <PopoverTrigger render={<Button variant="outline" />}>
                            弹出层
                        </PopoverTrigger>
                        <PopoverContent>
                            <PopoverTitle>已保存</PopoverTitle>
                            <PopoverDescription>
                                更改已应用到此设备。
                            </PopoverDescription>
                            <PopoverClose render={<Button size="sm" />}>
                                好
                            </PopoverClose>
                        </PopoverContent>
                    </Popover>

                    <Tooltip>
                        <TooltipTrigger
                            render={
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    aria-label="帮助"
                                />
                            }
                        >
                            ?
                        </TooltipTrigger>
                        <TooltipContent>帮助</TooltipContent>
                    </Tooltip>

                    <Button
                        variant="outline"
                        onClick={() => setToastOpen(true)}
                    >
                        提示
                    </Button>
                </div>
                {toastOpen && (
                    <UndoToast
                        placement="inline"
                        message="已移到废纸篓"
                        onUndo={() => setToastOpen(false)}
                        onClose={() => setToastOpen(false)}
                    />
                )}
            </Section>

            <Section title="分组列表">
                <SettingsGroup title="偏好">
                    <SettingsRow title="显示缩略图">
                        <Switch
                            aria-label="显示缩略图（列表）"
                            checked={enabled}
                            onCheckedChange={setEnabled}
                        />
                    </SettingsRow>
                    <SettingsRow title="默认引擎">
                        <Select
                            items={[
                                { value: "bing", label: "必应" },
                                { value: "google", label: "谷歌" },
                            ]}
                            value={engine}
                            onValueChange={(next) => {
                                if (next !== null) setEngine(next);
                            }}
                        >
                            <SelectTrigger
                                size="sm"
                                aria-label="默认引擎（列表）"
                            >
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value="bing">必应</SelectItem>
                                <SelectItem value="google">谷歌</SelectItem>
                            </SelectContent>
                        </Select>
                    </SettingsRow>
                    <SettingsRow title="清除缓存">
                        <Button variant="outline" size="sm">清除</Button>
                    </SettingsRow>
                </SettingsGroup>
            </Section>
        </PageShell>
    );
}
