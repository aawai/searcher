import type { DockEdge } from "@shared/dock.ts";
import { useDock } from "../../features/dock/DockProvider.tsx";

/**
 * Pure status viewfinder view for the retro handheld home screen.
 */
export function RetroHomeHudView({
    scheme,
    online,
    dockEdge,
}: {
    scheme: "light" | "dark";
    online: boolean;
    dockEdge: DockEdge;
}) {
    return (
        <div
            className="retro-home-hud"
            data-dock-edge={dockEdge}
            aria-hidden="true"
        >
            <span className="retro-home-hud__corner retro-home-hud__corner--tl" />
            <span className="retro-home-hud__corner retro-home-hud__corner--tr" />
            <span className="retro-home-hud__corner retro-home-hud__corner--bl" />
            <span className="retro-home-hud__corner retro-home-hud__corner--br" />
            <span className="retro-home-hud__plaque retro-home-hud__plaque--start">
                <span
                    className="retro-home-hud__led"
                    data-online={online ? "true" : "false"}
                />
                <span>{online ? "ONLINE" : "OFFLINE"}</span>
            </span>
            <span className="retro-home-hud__plaque retro-home-hud__plaque--end">
                <span>
                    {scheme === "dark" ? "16-BIT · NIGHT" : "16-BIT · DAY"}
                </span>
                <span className="retro-home-hud__ticks" />
            </span>
        </div>
    );
}

/**
 * Lightweight real-status viewfinder HUD for the retro handheld home screen.
 * Mounted only when the home canvas is visible in non-high-contrast retro mode,
 * keeping zero DOM and dock-subscription footprint across standard, vivid, and nocturne styles.
 */
export function RetroHomeHud({
    scheme,
    online,
}: {
    scheme: "light" | "dark";
    online: boolean;
}) {
    const { layout } = useDock();
    return (
        <RetroHomeHudView
            scheme={scheme}
            online={online}
            dockEdge={layout.edge}
        />
    );
}
