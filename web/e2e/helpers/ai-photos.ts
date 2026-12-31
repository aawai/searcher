import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const upstream = "https://raw.githubusercontent.com/scikit-image/scikit-image/v0.24.0/skimage/data/";
const rights = "https://github.com/scikit-image/scikit-image/blob/v0.24.0/skimage/data/_fetchers.py";

// PHOTO v1: fixed response order, no random seed. Crop from (left, top) to the
// stated size, then sharp 0.35.6 JPEG (quality 85, mozjpeg, metadata stripped).
const photos = [
    {
        id: "PHOTO-01-coffee",
        path: "../fixtures/ai-photo/coffee.jpg",
        source: upstream + "coffee.png",
        license: "CC0 — Rachel Michetti, courtesy of Pikolo Espresso Bar",
        evidence: rights + "#L912-L928",
        crop: { left: 12, top: 0 },
        gamma: { input: 1, output: 1.75 },
        size: "576x324",
        sha256: "c3127ad1c0e78ffecc4ace156a61a7a9f11d63318b9cda13d6af8d8b0a910888",
    },
    {
        id: "PHOTO-02-rocket",
        path: "../fixtures/ai-photo/rocket.jpg",
        source: upstream + "rocket.jpg",
        license: "Public domain — SpaceX, DSCOVR launch",
        evidence: rights + "#L1032-L1051",
        crop: { left: 200, top: 11 },
        size: "234x416",
        sha256: "43c9bf3a75d3e53ad745b332de180afe49642e957bab965ec8a7095ae0a8e40a",
    },
    {
        id: "PHOTO-03-hubble",
        path: "../fixtures/ai-photo/hubble_deep_field.jpg",
        source: upstream + "hubble_deep_field.jpg",
        license: "Public domain — NASA, Hubble eXtreme Deep Field",
        evidence: rights + "#L931-L952",
        crop: { left: 264, top: 160 },
        size: "512x512",
        sha256: "4b724ac2500a3db0a0c186b881f26445278c337453f8f156701b06d6ae93b415",
    },
    {
        id: "PHOTO-04-chelsea",
        path: "../fixtures/ai-photo/chelsea.jpg",
        source: upstream + "chelsea.png",
        license: "CC0 — Stefan van der Walt",
        evidence: rights + "#L890-L905",
        crop: { left: 0, top: 92 },
        size: "450x75",
        sha256: "384e65203ae2647014cea55aec1e2d8ac7b9ddaceb1b9d20244f77d911ce1657",
    },
];

export async function workspacePhotos() {
    return Promise.all(photos.map(async (photo) => {
        const bytes = await readFile(new URL(photo.path, import.meta.url));
        if (createHash("sha256").update(bytes).digest("hex") !== photo.sha256) {
            throw new Error(`Unexpected SHA-256 for ${photo.id}: ${photo.path}`);
        }
        return { ...photo, bytes, mimeType: "image/jpeg" as const };
    }));
}
