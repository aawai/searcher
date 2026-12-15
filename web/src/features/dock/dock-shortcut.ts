import { routes } from "../../app/routes.ts";

export interface DockRouteFlags {
    isHomePage: boolean;
    isAiPage: boolean;
    isWindowPage: boolean;
    isDockRoute: boolean;
}

export function resolveDockRouteFlags(pathname: string): DockRouteFlags {
    const isHomePage = pathname === "/" || pathname === routes.home;
    const isAiPage = pathname.startsWith(routes.ask);
    const isWindowPage = pathname === routes.account ||
        pathname === routes.trash ||
        pathname === routes.settings() ||
        pathname.startsWith(`${routes.settings()}/`);
    return {
        isHomePage,
        isAiPage,
        isWindowPage,
        isDockRoute: isHomePage || isAiPage || isWindowPage,
    };
}

export function canTriggerDockFocusShortcut(input: {
    hasUser: boolean;
    isDockRoute: boolean;
    suppressed: boolean;
    modalActive: boolean;
    keyboardOpen: boolean;
    ready: boolean;
}): boolean {
    return input.hasUser &&
        input.isDockRoute &&
        !input.suppressed &&
        !input.modalActive &&
        !input.keyboardOpen &&
        input.ready;
}
