export interface MobileDockSlotBudgetInput {
    availableWidth: number;
    systemCount: number;
    appCount: number;
    itemSize: number;
    gap: number;
}

/**
 * Computes an integer-slot width for `.dock-group--system` on narrow mobile
 * viewports when system + pinned apps overflow the dock bar. Returns `null`
 * when all system items fit without clipping.
 */
export function computeMobileSystemGroupWidth({
    availableWidth,
    systemCount,
    appCount,
    itemSize,
    gap,
}: MobileDockSlotBudgetInput): number | null {
    if (systemCount <= 0 || itemSize <= 0 || availableWidth <= 0) return null;
    const safeGap = Math.max(0, gap);
    const step = itemSize + safeGap;
    const slotsWidth = (count: number) =>
        count > 0 ? count * itemSize + (count - 1) * safeGap : 0;
    const sysFull = slotsWidth(systemCount);
    const appsFull = slotsWidth(appCount);
    if (sysFull + appsFull <= availableWidth) return null;

    if (appCount <= 0) {
        const slots = Math.max(
            1,
            Math.min(systemCount, Math.floor((availableWidth + safeGap) / step)),
        );
        return slots >= systemCount ? null : slotsWidth(slots);
    }

    const minApps = Math.min(appsFull, itemSize);
    const maxSysBudget = Math.max(itemSize, availableWidth - minApps);
    const proportional = (availableWidth * sysFull) / (sysFull + appsFull);
    const clamped = Math.min(
        sysFull,
        maxSysBudget,
        Math.max(itemSize, proportional),
    );
    let slots = Math.max(
        1,
        Math.min(systemCount, Math.floor((clamped + safeGap) / step)),
    );
    if (appsFull < availableWidth - slotsWidth(slots)) {
        const expandedBudget = availableWidth - appsFull;
        slots = Math.max(
            slots,
            Math.min(
                systemCount,
                Math.floor((expandedBudget + safeGap) / step),
            ),
        );
    }
    return slots >= systemCount ? null : slotsWidth(slots);
}
