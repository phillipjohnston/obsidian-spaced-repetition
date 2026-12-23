import type { DataAdapter } from "obsidian";

import { log_debug } from "src/logger";
import { NoteTypes } from "src/review-deck";

// v3: dropped vaultPath/noteCount
export const CACHE_VERSION = 3;

export interface CachedScheduling {
    srDue: string;
    srInterval: number;
    srEase: number;
    noteType: NoteTypes;
    rebalance: boolean;
}

export interface CachedNote {
    path: string;
    tags: string[];
    reviewTags: string[]; // Tags matching tagsToReview setting
    scheduling: CachedScheduling | null;
    mtime: number;
}

export interface ReviewCache {
    version: number;
    notes: Record<string, CachedNote>;
    settings: {
        tagsToReview: string[];
        noteFoldersToIgnore: string[];
    };
    lastUpdate: number;
}

const sameList = (a: string[], b: string[]): boolean =>
    a.length === b.length && a.every((value, i) => value === b[i]);

/** True if two entries for a note differ at most in `mtime` (and path). */
export function sameContent(a: CachedNote, b: CachedNote): boolean {
    const x = a.scheduling;
    const y = b.scheduling;
    return (
        sameList(a.tags, b.tags) &&
        sameList(a.reviewTags, b.reviewTags) &&
        (x === null || y === null
            ? x === y
            : x.srDue === y.srDue &&
              x.srInterval === y.srInterval &&
              x.srEase === y.srEase &&
              x.rebalance === y.rebalance)
    );
}

/**
 * Longest time a change stays unsaved. The file is over 10 MB for a large vault
 * and usually lives in a synced folder, so it shouldn't be written per edit. A
 * lost write costs nothing: entries are checked against Obsidian's own metadata
 * on the next sync.
 */
export const CACHE_SAVE_DELAY_MS = 60_000;

/** Reads and writes cache.json. */
export class CacheFile {
    private saveTimer = 0;

    constructor(
        private adapter: Pick<DataAdapter, "read" | "write" | "remove">,
        private path: string,
        private getCache: () => ReviewCache | null,
    ) {}

    async load(): Promise<ReviewCache | null> {
        try {
            const cache = JSON.parse(await this.adapter.read(this.path)) as ReviewCache;
            if (cache.version !== CACHE_VERSION || !cache.notes || !cache.settings) {
                log_debug("[Cache] Outdated or corrupted; rebuilding");
                return null;
            }
            log_debug(`[Cache] Loaded cache with ${Object.keys(cache.notes).length} notes`);
            return cache;
        } catch (error) {
            log_debug(`[Cache] Could not load cache, will rebuild: ${String(error)}`);
            return null;
        }
    }

    /** Save the cache at some point within the next CACHE_SAVE_DELAY_MS. */
    saveLater(): void {
        if (this.saveTimer) return;
        this.saveTimer = window.setTimeout(() => void this.flush(), CACHE_SAVE_DELAY_MS);
    }

    /** Write out any pending changes now. */
    async flush(): Promise<void> {
        if (!this.saveTimer) return;
        window.clearTimeout(this.saveTimer);
        this.saveTimer = 0;

        const cache = this.getCache();
        if (!cache) return;
        try {
            cache.lastUpdate = Date.now();
            await this.adapter.write(this.path, JSON.stringify(cache));
            log_debug("[Cache] Saved successfully");
        } catch (error) {
            log_debug(`[Cache] Error saving cache: ${String(error)}`);
        }
    }

    async delete(): Promise<void> {
        try {
            await this.adapter.remove(this.path);
            log_debug("[Cache] Deleted");
        } catch {
            log_debug("[Cache] No cache file to delete");
        }
    }
}
