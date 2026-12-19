import { assertEquals } from "@std/assert";
import type { AccentPreference } from "@shared/contracts.ts";
import { withUi } from "../ui/test-helpers.ts";
import { AccentSwatches } from "./AccentSwatches.tsx";

Deno.test("AccentSwatches renders all 10 swatches grouped 5+5 and emits selection changes", async () => {
    await withUi(async ({ host, render, actFlush }) => {
        const picked: AccentPreference[] = [];
        await render(
            <AccentSwatches
                value="wallpaper"
                onValueChange={(next) => picked.push(next)}
            />,
            10,
        );
        const sets = host.querySelectorAll(".accent-swatch-set");
        assertEquals(sets.length, 2);
        assertEquals(sets[0].querySelectorAll('[role="radio"]').length, 5);
        assertEquals(sets[1].querySelectorAll('[role="radio"]').length, 5);

        const radios = host.querySelectorAll<HTMLElement>('[role="radio"]');
        assertEquals(radios.length, 10);
        assertEquals(radios[0].getAttribute("aria-checked"), "true");

        await actFlush(() => {
            radios[5].click();
        }, 10);
        assertEquals(picked, ["orange"]);
    });
});
