import type { Appearance } from "./state.tsx";

export type HomeMastheadFields = Pick<
    Appearance,
    | "showHomeDate"
    | "showHomeTime"
    | "showHomeContinue"
    | "homeMastheadCollapsed"
>;

export type HomeMastheadPreset = "minimal" | "standard" | "full";
export type HomeMastheadMode = HomeMastheadPreset | "custom";

export const HOME_MASTHEAD_PRESETS: Readonly<
    Record<HomeMastheadPreset, HomeMastheadFields>
> = {
    minimal: {
        showHomeDate: false,
        showHomeTime: false,
        showHomeContinue: false,
        homeMastheadCollapsed: true,
    },
    standard: {
        showHomeDate: true,
        showHomeTime: false,
        showHomeContinue: true,
        homeMastheadCollapsed: true,
    },
    full: {
        showHomeDate: true,
        showHomeTime: true,
        showHomeContinue: true,
        homeMastheadCollapsed: false,
    },
};

export const HOME_MASTHEAD_PRESET_CHOICES = [
    ["minimal", "极简"],
    ["standard", "标准"],
    ["full", "完整"],
] as const satisfies readonly (readonly [HomeMastheadPreset, string])[];

export function resolveHomeMastheadMode(
    fields: HomeMastheadFields,
    isSignedIn: boolean,
): HomeMastheadMode {
    for (
        const [preset, target] of Object.entries(
            HOME_MASTHEAD_PRESETS,
        ) as [HomeMastheadPreset, HomeMastheadFields][]
    ) {
        if (
            fields.showHomeDate === target.showHomeDate &&
            fields.showHomeTime === target.showHomeTime &&
            fields.homeMastheadCollapsed === target.homeMastheadCollapsed &&
            (!isSignedIn ||
                fields.showHomeContinue === target.showHomeContinue)
        ) {
            return preset;
        }
    }
    return "custom";
}

export function homeMastheadPresetPatch(
    preset: HomeMastheadPreset,
    isSignedIn: boolean,
): Partial<HomeMastheadFields> {
    const target = HOME_MASTHEAD_PRESETS[preset];
    if (isSignedIn) return { ...target };
    return {
        showHomeDate: target.showHomeDate,
        showHomeTime: target.showHomeTime,
        homeMastheadCollapsed: target.homeMastheadCollapsed,
    };
}

export function describeHomeMasthead(
    fields: HomeMastheadFields,
    isSignedIn: boolean,
): string {
    const parts: string[] = [];
    if (fields.showHomeDate) parts.push("日期");
    if (fields.showHomeTime) parts.push("时间");
    if (isSignedIn && fields.showHomeContinue) parts.push("“继续”行");
    const content = parts.length > 0
        ? `显示${parts.join("、")}`
        : "仅保留搜索框与置顶内容";
    const narrow = fields.homeMastheadCollapsed
        ? "小屏默认收起"
        : "小屏默认展开";
    return `${content} · ${narrow}`;
}
