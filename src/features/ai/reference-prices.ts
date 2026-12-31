import { mergeCapabilities, type ReferenceCapabilities } from "./reference-capabilities.ts";
import { ReferenceCatalog } from "./reference-catalog.ts";
import { day, match } from "./reference-matching.ts";

export class ReferencePrices extends ReferenceCatalog {
    lookup(root: string, id: string) {
        const now = Date.now();
        const selected = match(this.priceCatalogs, root, id, now)?.first;
        return selected && now - selected.updatedAt > 7 * day ? { ...selected, stale: true } : selected;
    }

    capabilities(root: string, id: string): ReferenceCapabilities | undefined {
        const now = Date.now();
        const profiles = match(this.profileCatalogs, root, id, now);
        if (profiles) return mergeCapabilities(profiles.first, profiles.second, now);
    }
}
export const referencePrices = new ReferencePrices();
