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

/** A finite number from a frontmatter value, or null (blank, text, NaN...). */
export function toNumber(value: unknown): number | null {
    const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
    return typeof n === "number" && Number.isFinite(n) ? n : null;
}

export interface Scheduling {
    /** `sr-due` as written, which may not be a valid date; see `dueToUnix`. */
    due: string;
    interval: number;
    ease: number;
}

/**
 * The scheduling stored in a note's frontmatter, or null if the note is new:
 * a field is missing, or the interval or ease isn't a number.
 */
export function readScheduling(frontmatter: Record<string, unknown>): Scheduling | null {
    if (!Object.prototype.hasOwnProperty.call(frontmatter, "sr-due")) return null;
    const interval = toNumber(frontmatter["sr-interval"]);
    const ease = toNumber(frontmatter["sr-ease"]);
    if (interval === null || ease === null) return null;
    return { due: String(frontmatter["sr-due"]), interval, ease };
}

/** Local midnight of a due date, or null if it isn't a date. */
export function dueToUnix(due: string): number | null {
    // The format the plugin writes, parsed directly: trying three formats through
    // moment is over 20 times slower, and moment reads a day that doesn't exist
    // ("2024-02-31") as DD-MM-YYYY, giving a date years away.
    const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(due);
    if (iso) {
        const [year, month, day] = iso.slice(1).map(Number);
        const date = new Date(year, month - 1, day);
        return date.getMonth() === month - 1 && date.getDate() === day ? date.getTime() : null;
    }

    const unix = window.moment(due, DUE_DATE_FORMATS).valueOf();
    return Number.isNaN(unix) ? null : unix;
}

/** Parse a tag list setting ("#a #b", "a\nb") into normalized, non-empty tags. */
export function parseTagList(value: string): string[] {
    return value
        .split(/\s+/)
        .map((tag) => tag.trim())
        .filter((tag) => tag.length > 0)
        .map((tag) => (tag.startsWith("#") ? tag : "#" + tag));
}
