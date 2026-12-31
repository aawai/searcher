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
        const measure = (el: Element) => {
            const style = getComputedStyle(el);
            const layers: string[] = [];
            for (let at: Element | null = el; at; at = at.parentElement)
                layers.push(getComputedStyle(at).backgroundColor);
            layers.reverse();
            function ratio(color: string, outer = false) {
                paint("white");
                for (let i = 0; i < layers.length - Number(outer); i++) paint(layers[i]);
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
