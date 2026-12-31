import type { Page } from "playwright";

/** Computed ink over the element's CSS background stack. Photographs, gradients and
 * wallpaper compositing still need the paired screenshot, not a token estimate. */
export function workspaceInk(page: Page) {
    return page.evaluate(() => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
        const luminance = () => {
            const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
            const linear = (n: number) => n <= 10 ? n / 3294.6 : ((n / 255 + 0.055) / 1.055) ** 2.4;
            return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
        };
        const paint = (color: string) => {
            ctx.fillStyle = color;
            ctx.fillRect(0, 0, 1, 1);
        };
        const activity = '[role="img"][data-streaming="true"]';
        // Active tabs are transparent: their track paints a sliding ::before
        // underneath. Only count that layer when it actually covers the tab.
        const tabFill = (tab: Element) => {
            const track = tab.parentElement;
            if (!tab.matches('[role="tab"][aria-selected="true"]') ||
                !track?.matches('[data-variant="default"][data-indicator-ready="true"]')) return;
            const thumb = getComputedStyle(track, "::before");
            if (thumb.content === "none" || thumb.display === "none" || thumb.opacity !== "1") return;
            const transform = new DOMMatrix(thumb.transform);
            const r = tab.getBoundingClientRect();
            const t = track.getBoundingClientRect();
            const x = (r.x - t.x) * track.offsetWidth / t.width - track.clientLeft + track.scrollLeft;
            const y = (r.y - t.y) * track.offsetHeight / t.height - track.clientTop + track.scrollTop;
            if (Math.abs(x - transform.e) > 2 || Math.abs(y - transform.f) > 2 ||
                Math.abs(r.width * track.offsetWidth / t.width - parseFloat(thumb.width)) > 2 ||
                Math.abs(r.height * track.offsetHeight / t.height - parseFloat(thumb.height)) > 2)
                throw new Error("Sliding indicator is not aligned with the selected tab");
            return thumb.backgroundColor;
        };
        const measure = (el: Element) => {
            const style = getComputedStyle(el);
            const layers: string[] = [];
            for (let at: Element | null = el; at; at = at.parentElement)
                layers.push(getComputedStyle(at).backgroundColor);
            const fill = tabFill(el);
            function ratio(color: string, outer = false) {
                paint("white");
                for (let i = layers.length - 1; i > 0; i--) paint(layers[i]);
                if (!outer) {
                    if (fill) paint(fill);
                    paint(layers[0]);
                }
                const bg = luminance();
                paint(color);
                const fg = luminance();
                return +((Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05)).toFixed(2);
            }
            // A checked switch paints a thumb, not its inherited text color.
            const thumb = el.matches('[role="switch"]') && el.querySelector(":scope > span");
            const dot = el.matches(activity);
            const shape = el.matches("[data-ask-image-state]") && el.querySelector('[aria-hidden="true"]');
            return {
                font: style.fontSize,
                ...(fill && { tabFill: fill }),
                ink: dot ? ratio(style.backgroundColor, true) : ratio(thumb ? getComputedStyle(thumb).backgroundColor : style.color),
                ...(dot && { indicator: "activity-dot" }),
                ...(thumb && { indicator: "switch-thumb" }),
                ...(shape && { sizeOutline: ratio(getComputedStyle(shape).borderTopColor) }),
                border: ratio(style.borderTopColor),
                outline: style.outlineStyle === "none" ? null : {
                    width: style.outlineWidth, style: style.outlineStyle, ratio: ratio(style.outlineColor, true),
                },
                control: el.getAttribute("data-ask-action") ?? el.getAttribute("data-ask-field") ?? el.localName,
            };
        };
        const visible = (el: Element) => {
            const r = el.getBoundingClientRect();
            const target = el.matches(activity) ? el.parentElement! :
                el instanceof SVGElement ? el.closest("button") ?? el : el;
            return r.width > 0 && r.height > 0 && target.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        };
        const panel = Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"]'))
            .findLast(visible) ?? document.querySelector('[data-window-id="ai"]') ?? document;
        const samples = {
            text: "p,td,li",
            icon: 'button:not(:disabled) svg',
            field: 'textarea:not([aria-hidden="true"]),input[type="text"],input[type="search"]',
            selected: '[aria-selected="true"],[aria-checked="true"],[aria-current="page"],[aria-pressed="true"]',
            waiting: '[data-ask-image-state="waiting"]',
            generating: '[data-ask-image-state="generating"]',
            activity,
            status: '[role="status"]',
            alert: '[role="alert"],[data-tone="warning"]',
            title: 'h1,h2,h3',
            focus: ':focus-visible',
        };
        return Object.fromEntries(Object.entries(samples).flatMap(([name, selector]) => {
            const el = Array.from(panel.querySelectorAll(selector)).find(visible);
            return el ? [[name, measure(el)]] : [];
        }));
    });
}
