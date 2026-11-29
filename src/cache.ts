import { NoteTypes } from "src/review-deck";

// v3: dropped vaultPath/noteCount; entries are reconciled against file mtimes on sync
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
