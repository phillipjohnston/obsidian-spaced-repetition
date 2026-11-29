// Pure helpers shared across the plugin (no Obsidian runtime dependencies).

export const DUE_DATE_FORMATS = ["YYYY-MM-DD", "DD-MM-YYYY", "ddd MMM DD YYYY"];
export const NO_REBALANCE_TAG = "#no-rebalance";

/** True if `path` is `folder` itself or lies inside it (respecting path boundaries). */
export function isPathInFolder(path: string, folder: string): boolean {
    const prefix = folder.trim().replace(/\/+$/, "");
    if (prefix === "") return false;
    return path === prefix || path.startsWith(prefix + "/");
}

/** True if `path` is inside one of the ignored folders. */
export function isPathIgnored(path: string, ignoredFolders: string[]): boolean {
    return ignoredFolders.some((folder) => isPathInFolder(path, folder));
}

/** The configured review tags that `tags` matches (exactly or as a parent tag). */
export function matchingReviewTags(tags: string[], tagsToReview: string[]): string[] {
    return tagsToReview.filter((reviewTag) =>
        tags.some((tag) => tag === reviewTag || tag.startsWith(reviewTag + "/")),
    );
}

/** True if the frontmatter carries complete scheduling data. */
export function hasScheduling(frontmatter: Record<string, unknown>): boolean {
    return ["sr-due", "sr-interval", "sr-ease"].every((key) =>
        Object.prototype.hasOwnProperty.call(frontmatter, key),
    );
}

/** Parse a tag list setting ("#a #b", "a\nb") into normalized, non-empty tags. */
export function parseTagList(value: string): string[] {
    return value
        .split(/\s+/)
        .map((tag) => tag.trim())
        .filter((tag) => tag.length > 0)
        .map((tag) => (tag.startsWith("#") ? tag : "#" + tag));
}
