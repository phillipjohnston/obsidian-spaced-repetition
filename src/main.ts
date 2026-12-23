// TODO:
// - remove flashcard references
// - gut/simplify Locale support

import {
    Notice,
    Plugin,
    TAbstractFile,
    TFile,
    TFolder,
    getAllTags,
    FrontMatterCache,
} from "obsidian";

import { log_debug, setLogDebugMode } from "src/logger";

import { SRSettingTab, SRSettings, DEFAULT_SETTINGS } from "src/settings";
import { DueTodayView, DUE_TODAY_VIEW_TYPE } from "src/due-today-view";
import {
    ReviewResponse,
    calculateDueDate,
    doubleInterval,
    schedule,
    generatePostponeInterval,
} from "src/scheduling";
import { ReviewDeck, SchedNote, noteTypeFromEase } from "src/review-deck";
import { ReviewDeckSelectionModal } from "src/deck-modal";
import { RescheduleOptions, formatDate, planDates, selectBacklog } from "src/reschedule";
import { RescheduleBacklogModal } from "src/reschedule-modal";
import {
    DUE_DATE_FORMATS,
    NO_REBALANCE_TAG,
    hasScheduling,
    isPathIgnored,
    isPathInFolder,
    matchingReviewTags,
} from "src/note-utils";
import { t } from "src/lang/helpers";
import { appIcon } from "src/icons/appicon";
import { ReviewCache, CachedNote, CachedScheduling, CACHE_VERSION } from "src/cache";
import type { Moment } from "moment";

interface PluginData {
    settings: SRSettings;
    historyDeck: string | null;
    /** Note path -> date (YYYY-MM-DD) it was last postponed; blocks auto-review that day. */
    postponedOn: Record<string, string>;
}

const DAY_MS = 24 * 3600 * 1000;

/** How long a write made by the plugin itself suppresses auto-review for that note. */
const SELF_WRITE_WINDOW_MS = 5000;

function today(): string {
    return window.moment().format("YYYY-MM-DD");
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function parseDue(due: unknown): number {
    return window.moment(String(due), DUE_DATE_FORMATS).valueOf();
}

function toSchedNote(file: TFile, scheduling: CachedScheduling): SchedNote {
    return {
        note: file,
        dueUnix: parseDue(scheduling.srDue),
        ease: scheduling.srEase,
        noteType: scheduling.noteType,
        interval: scheduling.srInterval,
        rebalance: scheduling.rebalance,
    };
}

export default class SRPlugin extends Plugin {
    private statusBar!: HTMLElement;
    public data!: PluginData;

    /** Decks keyed by review tag. */
    public reviewDecks: Record<string, ReviewDeck> = {};
    /** Ad-hoc decks (folder, high-interval, most-overdue reviews). */
    private tempDecks: Record<string, ReviewDeck> = {};
    public lastSelectedReviewDeck: string | null = null;

    private cache: ReviewCache | null = null;
    private cacheSaveTimer = 0;

    /** Paths the plugin just wrote to, mapped to when the suppression expires. */
    private selfWrites = new Map<string, number>();

    async onload(): Promise<void> {
        await this.loadPluginData();

        appIcon();
        setLogDebugMode(this.data.settings.showDebugMessages);

        this.registerView(DUE_TODAY_VIEW_TYPE, (leaf) => new DueTodayView(leaf, this));

        this.statusBar = this.addStatusBarItem();
        this.statusBar.classList.add("mod-clickable");
        this.statusBar.setAttribute("aria-label", t("OPEN_NOTE_FOR_REVIEW"));
        this.statusBar.setAttribute("aria-label-position", "top");
        this.statusBar.addEventListener("click", () => this.reviewNextNoteModal());

        if (!this.data.settings.disableFileMenuReviewOptions) {
            this.registerEvent(
                this.app.workspace.on("file-menu", (menu, fileish: TAbstractFile) => {
                    if (fileish instanceof TFile && fileish.extension === "md") {
                        const items: [string, ReviewResponse][] = [
                            [t("REVIEW_EASY_FILE_MENU"), ReviewResponse.Easy],
                            [t("REVIEW_GOOD_FILE_MENU"), ReviewResponse.Good],
                            [t("REVIEW_HARD_FILE_MENU"), ReviewResponse.Hard],
                        ];
                        for (const [title, response] of items) {
                            menu.addItem((item) => {
                                item.setTitle(title)
                                    .setIcon("SpacedRepIcon")
                                    .onClick(() => this.saveReviewResponse(fileish, response));
                            });
                        }
                    } else if (fileish instanceof TFolder) {
                        menu.addItem((item) => {
                            item.setTitle("Review All Cards in Folder")
                                .setIcon("SpacedRepIcon")
                                .onClick(() => this.reviewFolderCards(fileish));
                        });
                    }
                }),
            );
        }

        // Incremental cache/deck updates. Obsidian fires "changed" whenever a file
        // is (re)indexed, including newly created files.
        this.registerEvent(
            this.app.metadataCache.on("changed", (file) => {
                void this.onFileMetadataChanged(file);
            }),
        );
        this.registerEvent(
            this.app.vault.on("delete", (file) => {
                if (file instanceof TFile) this.onFileDeleted(file);
            }),
        );
        this.registerEvent(
            this.app.vault.on("rename", (file, oldPath) => {
                if (file instanceof TFile) this.onFileRenamed(file, oldPath);
            }),
        );

        this.addCommand({
            id: "srs-note-review-open-note",
            name: t("OPEN_NOTE_FOR_REVIEW"),
            callback: () => this.reviewNextNoteModal(),
        });

        this.addCommand({
            id: "reschedule-backlog",
            name: "Reschedule Backlog",
            callback: () => {
                new RescheduleBacklogModal(this.app, Object.keys(this.reviewDecks), (options) =>
                    this.rescheduleBacklog(options),
                ).open();
            },
        });

        this.addActiveNoteCommand("srs-note-review-postpone", t("POSTPONE_NOTE_CMD"), (file) =>
            this.saveReviewResponse(file, ReviewResponse.Postpone),
        );
        this.addActiveNoteCommand(
            "srs-note-review-postpone-long",
            t("POSTPONE_LONG_NOTE_CMD"),
            (file) => this.saveReviewResponse(file, ReviewResponse.PostponeLong),
        );

        this.addCommand({
            id: "srs-note-review-skip",
            name: t("SKIP_NOTE_CMD"),
            callback: () => this.skipCurrentNote(),
        });

        this.addCommand({
            id: "srs-note-review-sync",
            name: "Rebuild deck index",
            callback: () => this.sync(),
        });

        this.addCommand({
            id: "srs-note-review-force-rebuild-cache",
            name: "Force Rebuild Cache",
            callback: async () => {
                await this.invalidateCache();
                await this.sync(true);
                new Notice("Cache rebuilt successfully");
            },
        });

        this.addActiveNoteCommand("srs-note-review-easy", t("REVIEW_NOTE_EASY_CMD"), (file) =>
            this.saveReviewResponse(file, ReviewResponse.Easy),
        );
        this.addActiveNoteCommand("srs-note-review-good", t("REVIEW_NOTE_GOOD_CMD"), (file) =>
            this.saveReviewResponse(file, ReviewResponse.Good),
        );
        this.addActiveNoteCommand("srs-note-review-hard", t("REVIEW_NOTE_HARD_CMD"), (file) =>
            this.saveReviewResponse(file, ReviewResponse.Hard),
        );
        this.addActiveNoteCommand("srs-note-review-reset", t("RESET_NOTE_CMD"), (file) =>
            this.resetNoteReview(file),
        );
        this.addActiveNoteCommand(
            "srs-note-review-double-interval",
            t("DOUBLE_INTERVAL_CMD"),
            (file) => this.saveReviewResponse(file, ReviewResponse.DoubleInterval),
        );
        this.addActiveNoteCommand(
            "srs-note-review-double-interval-schedule",
            t("DOUBLE_INTERVAL_SCHEDULE_CMD"),
            (file) => this.saveReviewResponse(file, ReviewResponse.DoubleIntervalSchedule),
        );

        this.addCommand({
            id: "srs-note-review-high-interval",
            name: "Review High-Interval Notes",
            callback: () => this.reviewHighIntervalNotes(),
        });

        this.addCommand({
            id: "srs-note-review-most-overdue",
            name: "Review Most Overdue Notes",
            callback: () => this.reviewMostOverdueNotes(),
        });

        this.addCommand({
            id: "srs-open-due-today-view",
            name: t("DUE_TODAY_OPEN_CMD"),
            callback: () => this.openDueTodayView(),
        });

        this.addSettingTab(new SRSettingTab(this.app, this));

        this.app.workspace.onLayoutReady(() => {
            window.setTimeout(() => {
                void this.sync();
            }, 2000);
        });
    }

    onunload(): void {
        // Flush any pending debounced cache write
        if (this.cacheSaveTimer) {
            window.clearTimeout(this.cacheSaveTimer);
            this.cacheSaveTimer = 0;
            void this.writeCache();
        }
    }

    private addActiveNoteCommand(
        id: string,
        name: string,
        action: (file: TFile) => Promise<void>,
    ): void {
        this.addCommand({
            id,
            name,
            callback: async () => {
                const openFile = this.app.workspace.getActiveFile();
                if (openFile && openFile.extension === "md") {
                    await action(openFile);
                }
            },
        });
    }

    // Deck state

    private getDeck(deckKey: string | null): ReviewDeck | null {
        if (deckKey === null) return null;
        return this.reviewDecks[deckKey] ?? this.tempDecks[deckKey] ?? null;
    }

    /** Unique scheduled notes across all tag decks. */
    private uniqueScheduledNotes(): SchedNote[] {
        const byPath = new Map<string, SchedNote>();
        for (const deck of Object.values(this.reviewDecks)) {
            for (const sn of deck.scheduledNotes) byPath.set(sn.note.path, sn);
        }
        return [...byPath.values()];
    }

    private totalDueCount(now = Date.now()): number {
        return this.uniqueScheduledNotes().filter((sn) => sn.dueUnix <= now).length;
    }

    /** Histogram of due notes by days-from-now, used for load balancing. */
    private dueDatesHistogram(now = Date.now()): Record<number, number> {
        const histogram: Record<number, number> = {};
        for (const sn of this.uniqueScheduledNotes()) {
            const nDays = Math.ceil((sn.dueUnix - now) / DAY_MS);
            histogram[nDays] = (histogram[nDays] ?? 0) + 1;
        }
        return histogram;
    }

    private addNoteToDeck(deck: ReviewDeck, file: TFile, cached: CachedNote): void {
        if (cached.scheduling) {
            deck.scheduledNotes.push(toSchedNote(file, cached.scheduling));
        } else {
            deck.newNotes.push(file);
        }
    }

    private rebuildDecks(): void {
        this.reviewDecks = {};
        this.tempDecks = {};
        if (!this.cache) return;

        for (const cached of Object.values(this.cache.notes)) {
            if (cached.reviewTags.length === 0) continue;
            const file = this.app.vault.getAbstractFileByPath(cached.path);
            if (!(file instanceof TFile)) continue;

            for (const tag of cached.reviewTags) {
                this.reviewDecks[tag] ??= new ReviewDeck(tag);
                this.addNoteToDeck(this.reviewDecks[tag], file, cached);
            }
        }

        for (const deck of Object.values(this.reviewDecks)) deck.sort();
        log_debug(`[Sync] Built ${Object.keys(this.reviewDecks).length} decks`);
    }

    /** Re-place one note in every deck after its cache entry changed (null = removed). */
    private updateNoteInDecks(path: string, cached: CachedNote | null): void {
        const file = this.app.vault.getAbstractFileByPath(path);
        const live = cached !== null && cached.reviewTags.length > 0 && file instanceof TFile;

        for (const deck of Object.values(this.reviewDecks)) {
            if (deck.hasNote(path)) deck.removeNote(path);
        }

        if (live) {
            for (const tag of cached.reviewTags) {
                this.reviewDecks[tag] ??= new ReviewDeck(tag);
                this.addNoteToDeck(this.reviewDecks[tag], file, cached);
                this.reviewDecks[tag].sort();
            }
        }

        // Prune decks emptied by this change (after re-adding, so a deck that
        // keeps the note also keeps its review-session state)
        for (const [key, deck] of Object.entries(this.reviewDecks)) {
            if (deck.isEmpty) delete this.reviewDecks[key];
        }

        // Temp decks keep their membership; just refresh (or drop) the entry
        for (const deck of Object.values(this.tempDecks)) {
            if (!deck.hasNote(path)) continue;
            deck.removeNote(path);
            if (live) {
                this.addNoteToDeck(deck, file, cached);
                deck.sort();
            }
        }
    }

    private refreshUI(): void {
        this.updateStatusBar();
        for (const leaf of this.app.workspace.getLeavesOfType(DUE_TODAY_VIEW_TYPE)) {
            if (leaf.view instanceof DueTodayView) leaf.view.redraw();
        }
    }

    private updateStatusBar(): void {
        const deck = this.getDeck(this.lastSelectedReviewDeck);
        if (deck) {
            this.statusBar.setText(`${deck.deckName}: ${deck.dueCount()} due`);
        } else {
            this.lastSelectedReviewDeck = null;
            this.statusBar.setText(`All: ${this.totalDueCount()} due`);
        }
    }

    // Sync & cache

    async sync(forceFullRebuild = false): Promise<void> {
        const startTime = Date.now();

        if (forceFullRebuild) {
            this.cache = null;
        } else if (!this.cache) {
            this.cache = await this.loadCache();
        }
        if (this.cache && !this.cacheMatchesSettings(this.cache)) {
            log_debug("[Cache] Settings changed, rebuilding");
            this.cache = null;
        }

        const cache: ReviewCache = this.cache ?? {
            version: CACHE_VERSION,
            notes: {},
            settings: {
                tagsToReview: [...this.data.settings.tagsToReview],
                noteFoldersToIgnore: [...this.data.settings.noteFoldersToIgnore],
            },
            lastUpdate: Date.now(),
        };
        this.cache = cache;

        // Reconcile the cache with the vault: (re)index files that are new or
        // modified since they were cached (e.g. synced from another device while
        // Obsidian was closed) and drop entries for files that are gone.
        const seen = new Set<string>();
        let reindexed = 0;
        for (const file of this.app.vault.getMarkdownFiles()) {
            if (this.isFileIgnored(file.path)) continue;
            seen.add(file.path);
            const cached = cache.notes[file.path];
            if (!cached || cached.mtime !== file.stat.mtime) {
                cache.notes[file.path] = this.buildCachedNote(file);
                reindexed++;
            }
        }
        for (const path of Object.keys(cache.notes)) {
            if (!seen.has(path)) delete cache.notes[path];
        }

        this.rebuildDecks();
        this.saveCache();

        log_debug(`[Sync] Reindexed ${reindexed} notes; completed in ${Date.now() - startTime}ms`);
        this.refreshUI();
    }

    private getCacheFilePath(): string {
        return `${this.manifest.dir}/cache.json`;
    }

    private async loadCache(): Promise<ReviewCache | null> {
        try {
            const data = await this.app.vault.adapter.read(this.getCacheFilePath());
            const cache = JSON.parse(data) as ReviewCache;

            if (cache.version !== CACHE_VERSION || !cache.notes || !cache.settings) {
                log_debug("[Cache] Missing, outdated or corrupted; rebuilding");
                return null;
            }

            log_debug(`[Cache] Loaded cache with ${Object.keys(cache.notes).length} notes`);
            return cache;
        } catch (error) {
            log_debug("[Cache] Error loading cache, will rebuild: " + errorMessage(error));
            return null;
        }
    }

    private cacheMatchesSettings(cache: ReviewCache): boolean {
        const sameSet = (a: string[], b: string[]) =>
            a.length === b.length && [...a].sort().every((v, i) => v === [...b].sort()[i]);
        return (
            sameSet(cache.settings.tagsToReview, this.data.settings.tagsToReview) &&
            sameSet(cache.settings.noteFoldersToIgnore, this.data.settings.noteFoldersToIgnore)
        );
    }

    /** Debounced cache write. */
    private saveCache(): void {
        if (!this.cache) return;
        window.clearTimeout(this.cacheSaveTimer);
        this.cacheSaveTimer = window.setTimeout(() => {
            this.cacheSaveTimer = 0;
            void this.writeCache();
        }, 2000);
    }

    private async writeCache(): Promise<void> {
        if (!this.cache) return;
        try {
            this.cache.lastUpdate = Date.now();
            await this.app.vault.adapter.write(this.getCacheFilePath(), JSON.stringify(this.cache));
            log_debug("[Cache] Saved successfully");
        } catch (error) {
            log_debug("[Cache] Error saving cache: " + errorMessage(error));
        }
    }

    private async invalidateCache(): Promise<void> {
        this.cache = null;
        try {
            await this.app.vault.adapter.remove(this.getCacheFilePath());
            log_debug("[Cache] Invalidated and deleted");
        } catch {
            log_debug("[Cache] No cache file to delete");
        }
    }

    private buildCachedNote(file: TFile): CachedNote {
        const fileCachedData = this.app.metadataCache.getFileCache(file) ?? {};
        const frontmatter: FrontMatterCache | Record<string, unknown> =
            fileCachedData.frontmatter ?? {};
        const tags = getAllTags(fileCachedData) ?? [];

        let scheduling: CachedScheduling | null = null;
        if (hasScheduling(frontmatter)) {
            const ease = Number(frontmatter["sr-ease"]);
            scheduling = {
                srDue: String(frontmatter["sr-due"]),
                srInterval: Number(frontmatter["sr-interval"]),
                srEase: ease,
                noteType: noteTypeFromEase(ease),
                rebalance: !tags.includes(NO_REBALANCE_TAG),
            };
        }

        return {
            path: file.path,
            tags,
            reviewTags: matchingReviewTags(tags, this.data.settings.tagsToReview),
            scheduling,
            mtime: file.stat.mtime,
        };
    }

    private isFileIgnored(path: string): boolean {
        return isPathIgnored(path, this.data.settings.noteFoldersToIgnore);
    }

    // Vault events

    /** Rebuild one note's cache entry and deck placement. Returns true if anything changed. */
    private refreshNote(file: TFile): boolean {
        if (!this.cache) return false;
        const previous = this.cache.notes[file.path] ?? null;

        if (this.isFileIgnored(file.path)) {
            if (!previous) return false;
            delete this.cache.notes[file.path];
            this.updateNoteInDecks(file.path, null);
            return true;
        }

        const cached = this.buildCachedNote(file);
        this.cache.notes[file.path] = cached;

        const changed =
            previous === null ||
            JSON.stringify([previous.reviewTags, previous.scheduling]) !==
                JSON.stringify([cached.reviewTags, cached.scheduling]);
        if (changed) this.updateNoteInDecks(file.path, cached);
        return changed;
    }

    private async onFileMetadataChanged(file: TFile): Promise<void> {
        if (!this.cache || file.extension !== "md") return;

        if (this.refreshNote(file)) this.refreshUI();
        this.saveCache();

        if (this.consumeSelfWrite(file.path)) return;
        await this.maybeAutoReviewOnEdit(file);
    }

    private onFileDeleted(file: TFile): void {
        if (!this.cache || !this.cache.notes[file.path]) return;
        delete this.cache.notes[file.path];
        this.updateNoteInDecks(file.path, null);
        this.refreshUI();
        this.saveCache();
    }

    private onFileRenamed(file: TFile, oldPath: string): void {
        if (!this.cache || file.extension !== "md") return;
        if (this.cache.notes[oldPath]) {
            delete this.cache.notes[oldPath];
            this.updateNoteInDecks(oldPath, null);
        }
        if (oldPath in this.data.postponedOn) {
            this.data.postponedOn[file.path] = this.data.postponedOn[oldPath];
            delete this.data.postponedOn[oldPath];
            void this.savePluginData();
        }
        this.refreshNote(file);
        this.refreshUI();
        this.saveCache();
    }

    private markSelfWrite(path: string): void {
        this.selfWrites.set(path, Date.now() + SELF_WRITE_WINDOW_MS);
    }

    /**
     * True if this change was caused by the plugin's own frontmatter write. The
     * metadata "changed" event arrives asynchronously after the write resolves,
     * so a simple in-progress flag can't detect it.
     */
    private consumeSelfWrite(path: string): boolean {
        const expiry = this.selfWrites.get(path);
        if (expiry === undefined) return false;
        this.selfWrites.delete(path);
        return Date.now() <= expiry;
    }

    // Reviewing

    /** Interval/ease for a note's first review, or null if `sr-type` is invalid. */
    private initialScheduling(
        frontmatter: Record<string, unknown>,
    ): { interval: number; ease: number } | null {
        const settings = this.data.settings;
        const srType = frontmatter["sr-type"] ?? settings.defaultNoteType;

        if (srType === "geometric") {
            return { interval: 1, ease: -settings.geometricNoteFactor };
        }
        if (srType === "periodic") {
            const interval = Object.prototype.hasOwnProperty.call(frontmatter, "sr-interval")
                ? Number(frontmatter["sr-interval"])
                : settings.periodicNoteDefaultInterval;
            return { interval, ease: 0 };
        }
        if (srType === "standard") {
            return { interval: 1, ease: settings.baseEase };
        }
        return null;
    }

    async saveReviewResponse(
        note: TFile,
        response: ReviewResponse,
        autoAdvance = true,
    ): Promise<void> {
        if (this.isFileIgnored(note.path)) {
            new Notice(t("NOTE_IN_IGNORED_FOLDER"));
            return;
        }

        const fileCachedData = this.app.metadataCache.getFileCache(note) ?? {};
        const frontmatter: FrontMatterCache | Record<string, unknown> =
            fileCachedData.frontmatter ?? {};
        const tags = getAllTags(fileCachedData) ?? [];

        if (matchingReviewTags(tags, this.data.settings.tagsToReview).length === 0) {
            new Notice(t("PLEASE_TAG_NOTE"));
            return;
        }

        const now = Date.now();
        const noteIsNew = !hasScheduling(frontmatter);
        let ease: number;
        let interval: number;
        let delayBeforeReview = 0;

        if (noteIsNew) {
            const initial = this.initialScheduling(frontmatter);
            if (!initial) {
                new Notice("sr-type attribute can only be standard, geometric or periodic");
                return;
            }
            ({ interval, ease } = initial);
        } else {
            interval = Number(frontmatter["sr-interval"]);
            ease = Number(frontmatter["sr-ease"]);
            delayBeforeReview = now - parseDue(frontmatter["sr-due"]);
        }

        const scheduleWeekends = this.data.settings.scheduleWeekends;
        let due: Moment;
        if (response === ReviewResponse.Postpone || response === ReviewResponse.PostponeLong) {
            // Jitter the postponement so postponed notes don't all land on the
            // same day. The note's own interval is left untouched.
            //  - Postpone: 10 days base, [-5, 5] variation
            //  - PostponeLong: 25 days base, [-7, 7] variation
            const postponeInterval =
                response === ReviewResponse.Postpone
                    ? generatePostponeInterval(interval, 10, 5)
                    : generatePostponeInterval(interval, 25, 7);
            due = calculateDueDate(postponeInterval, scheduleWeekends);
            log_debug("Postponing for " + postponeInterval + " days");
        } else if (
            response === ReviewResponse.DoubleInterval ||
            response === ReviewResponse.DoubleIntervalSchedule
        ) {
            interval = doubleInterval(interval, this.data.settings.maximumInterval);
            due = calculateDueDate(interval, scheduleWeekends);
            log_debug("Doubling interval to " + interval + " days");
        } else {
            ({ interval, ease } = schedule(
                response,
                interval,
                ease,
                delayBeforeReview,
                this.data.settings,
                this.dueDatesHistogram(now),
            ));

            // Jitter first-time and geometric notes so they don't stack up on the
            // same days (geometric notes progress on identical sequences). The
            // jitter affects the due date only, not the stored interval.
            let intervalWithJitter = interval;
            if (noteIsNew || ease < 0) {
                const variationWindow = ease < 0 ? 10 : 5;
                const jitter = Math.round(Math.random() * variationWindow);
                log_debug("Adding jitter to note schedule: " + jitter);
                intervalWithJitter = interval + jitter;
            }
            due = calculateDueDate(intervalWithJitter, scheduleWeekends);
        }

        const dueString = due.format("YYYY-MM-DD");
        // Postponing (and a plain interval doubling) doesn't count as a review
        const marksReviewed = !(
            response === ReviewResponse.Postpone ||
            response === ReviewResponse.PostponeLong ||
            response === ReviewResponse.DoubleInterval
        );
        const todayString = today();

        this.markSelfWrite(note.path);
        await this.app.fileManager.processFrontMatter(note, (fm) => {
            fm["sr-interval"] = interval;
            fm["sr-due"] = dueString;
            fm["sr-ease"] = ease;
            if (marksReviewed) {
                fm["reviewed"] = todayString;
            }
        });

        // A postponement blocks auto-review for the rest of the day; a real
        // review clears it.
        const wasPostponed = note.path in this.data.postponedOn;
        if (!marksReviewed) {
            this.data.postponedOn[note.path] = todayString;
            await this.savePluginData();
        } else if (wasPostponed) {
            delete this.data.postponedOn[note.path];
            await this.savePluginData();
        }

        // Update cache and decks right away (the metadata event arrives later)
        if (this.cache) {
            const cached = this.buildCachedNote(note);
            cached.scheduling = {
                srDue: dueString,
                srInterval: interval,
                srEase: ease,
                noteType: noteTypeFromEase(ease),
                rebalance: !tags.includes(NO_REBALANCE_TAG),
            };
            this.cache.notes[note.path] = cached;
            this.updateNoteInDecks(note.path, cached);
            this.saveCache();
        }

        new Notice(t("RESPONSE_RECEIVED"));
        this.refreshUI();

        const deck = this.getDeck(this.lastSelectedReviewDeck);
        if (
            autoAdvance &&
            this.data.settings.autoNextNote &&
            deck &&
            deck.lastOpened === note.path &&
            this.lastSelectedReviewDeck !== null
        ) {
            await this.reviewNextNote(this.lastSelectedReviewDeck);
        }
    }

    async resetNoteReview(note: TFile): Promise<void> {
        await this.app.fileManager.processFrontMatter(note, (frontmatter) => {
            for (const key of Object.keys(frontmatter)) {
                if (key.startsWith("sr-")) {
                    delete frontmatter[key];
                }
            }
        });

        new Notice(t("NOTE_RESET"));
    }

    reviewNextNoteModal(): void {
        const reviewDeckNames = Object.keys(this.reviewDecks);
        if (reviewDeckNames.length === 1) {
            void this.reviewNextNote(reviewDeckNames[0]);
        } else {
            const deckSelectionModal = new ReviewDeckSelectionModal(this.app, reviewDeckNames);
            deckSelectionModal.submitCallback = (deckKey: string) => {
                void this.reviewNextNote(deckKey);
            };
            deckSelectionModal.open();
        }
    }

    private selectDeck(deckKey: string, deck: ReviewDeck): void {
        if (this.lastSelectedReviewDeck !== deckKey) {
            this.lastSelectedReviewDeck = deckKey;
            deck.startSession();
        }
    }

    async reviewNextNote(deckKey: string): Promise<void> {
        const deck = this.getDeck(deckKey);
        if (!deck) {
            new Notice(t("NO_DECK_EXISTS", { deckName: deckKey }));
            return;
        }

        this.selectDeck(deckKey, deck);
        const next = deck.nextNote(this.data.settings.openRandomNote);
        this.updateStatusBar();

        if (!next) {
            new Notice(t("ALL_CAUGHT_UP"));
            return;
        }

        log_debug(`[Review] Opening ${next.path} from ${deckKey} (${deck.dueCount()} due)`);
        deck.lastOpened = next.path;
        await this.app.workspace.getLeaf().openFile(next);
    }

    /** Open a note from a deck outside the normal flow (e.g. the Due Today view). */
    async openFromDeck(deckKey: string, file: TFile): Promise<void> {
        const deck = this.getDeck(deckKey);
        if (deck) {
            this.selectDeck(deckKey, deck);
            deck.lastOpened = file.path;
            this.updateStatusBar();
        }
        await this.app.workspace.getLeaf().openFile(file);
    }

    private async skipCurrentNote(): Promise<void> {
        const deckKey = this.lastSelectedReviewDeck;
        const deck = this.getDeck(deckKey);
        if (!deck || deckKey === null) return;

        const active = this.app.workspace.getActiveFile();
        const path = active && deck.hasNote(active.path) ? active.path : deck.lastOpened;
        if (path) deck.skipped.add(path);

        await this.reviewNextNote(deckKey);
    }

    /**
     * Build an ad-hoc deck from cached review notes and start reviewing it.
     * `includeScheduled` filters scheduled notes; `includeNew` filters new notes.
     */
    private async startTempReview(
        name: string,
        includeScheduled: (sn: SchedNote, cached: CachedNote) => boolean,
        includeNew: ((cached: CachedNote) => boolean) | null,
        emptyMessage: string,
        startMessage: (deck: ReviewDeck) => string,
    ): Promise<void> {
        if (!this.cache) {
            new Notice("Review index is still loading; try again in a moment.");
            return;
        }

        const deck = new ReviewDeck(name);
        for (const cached of Object.values(this.cache.notes)) {
            if (cached.reviewTags.length === 0) continue;
            const file = this.app.vault.getAbstractFileByPath(cached.path);
            if (!(file instanceof TFile)) continue;

            if (cached.scheduling) {
                const sn = toSchedNote(file, cached.scheduling);
                if (includeScheduled(sn, cached)) deck.scheduledNotes.push(sn);
            } else if (includeNew?.(cached)) {
                deck.newNotes.push(file);
            }
        }

        if (deck.isEmpty) {
            new Notice(emptyMessage);
            return;
        }

        deck.sort();
        this.tempDecks[name] = deck;
        // Force a fresh session even if this temp deck was selected before
        this.lastSelectedReviewDeck = null;

        new Notice(startMessage(deck));
        await this.reviewNextNote(name);
    }

    private async reviewFolderCards(folder: TFolder): Promise<void> {
        const inFolder = (cached: CachedNote) =>
            folder.isRoot() || isPathInFolder(cached.path, folder.path);

        await this.startTempReview(
            `Folder: ${folder.path}`,
            (_sn, cached) => inFolder(cached),
            inFolder,
            "No review cards found in this folder",
            (deck) =>
                `Starting review: ${deck.dueCount()} due, ${deck.newNotes.length} new (${
                    deck.scheduledNotes.length + deck.newNotes.length
                } total)`,
        );
    }

    private async reviewHighIntervalNotes(): Promise<void> {
        const threshold = this.data.settings.highIntervalThreshold;
        const now = Date.now();

        await this.startTempReview(
            `High interval (${threshold}+ days)`,
            (sn) => sn.dueUnix <= now && sn.interval >= threshold,
            null,
            `No due notes with interval >= ${threshold} days`,
            (deck) =>
                `Starting high-interval review: ${deck.dueCount()} notes with interval >= ${threshold} days`,
        );
    }

    private async reviewMostOverdueNotes(): Promise<void> {
        const threshold = this.data.settings.mostOverdueThreshold;
        const now = Date.now();
        const thresholdMs = threshold * DAY_MS;

        await this.startTempReview(
            `Overdue (${threshold}+ days)`,
            (sn) => now - sn.dueUnix >= thresholdMs,
            null,
            `No notes overdue by ${threshold}+ days`,
            (deck) =>
                `Starting most-overdue review: ${deck.dueCount()} notes overdue by ${threshold}+ days`,
        );
    }

    private async rescheduleBacklog(options: RescheduleOptions): Promise<void> {
        const today = new Date();
        today.setHours(0, 0, 0, 0);

        const notes = selectBacklog(this.reviewDecks, options, today.getTime());
        if (notes.length === 0) {
            new Notice("No past-due notes match those filters");
            return;
        }

        const dates = planDates(notes.length, options.days, options.includeWeekends, today);
        new Notice(`Rescheduling ${notes.length} notes over ${options.days} days…`);

        for (let i = 0; i < notes.length; i++) {
            const file = notes[i].note;
            const dueString = formatDate(dates[i]);

            this.markSelfWrite(file.path);
            await this.app.fileManager.processFrontMatter(file, (fm) => {
                fm["sr-due"] = dueString;
            });

            const cached = this.cache?.notes[file.path];
            if (cached?.scheduling) {
                cached.scheduling = { ...cached.scheduling, srDue: dueString };
                this.updateNoteInDecks(file.path, cached);
            }
            log_debug(`[Reschedule] ${file.path} -> ${dueString}`);
        }

        this.saveCache();
        this.refreshUI();
        new Notice(`Rescheduled ${notes.length} notes`);
    }

    // Auto-review on edit

    private async maybeAutoReviewOnEdit(file: TFile): Promise<void> {
        const settings = this.data.settings;

        // Only trigger for the currently active file — ignore external edits
        const activeFile = this.app.workspace.getActiveFile();
        if (!activeFile || activeFile.path !== file.path) return;

        if (
            !settings.autoMarkReviewedStandard &&
            !settings.autoMarkReviewedPeriodic &&
            !settings.autoMarkReviewedGeometric
        ) {
            return;
        }

        const fileCachedData = this.app.metadataCache.getFileCache(file) ?? {};
        const frontmatter: FrontMatterCache | Record<string, unknown> =
            fileCachedData.frontmatter ?? {};

        // Once-per-day debounce
        if (frontmatter["reviewed"] === today()) return;

        // Postponed (or interval-doubled) today: leave it alone until tomorrow
        if (this.data.postponedOn[file.path] === today()) return;

        // Per-note opt-out
        if (frontmatter["sr-no-auto-review"] === true) return;

        const tags = getAllTags(fileCachedData) ?? [];
        if (matchingReviewTags(tags, settings.tagsToReview).length === 0) return;

        const typeEnabled = (type: string): boolean =>
            type === "geometric"
                ? settings.autoMarkReviewedGeometric
                : type === "periodic"
                  ? settings.autoMarkReviewedPeriodic
                  : settings.autoMarkReviewedStandard;

        if (!hasScheduling(frontmatter)) {
            // Never-reviewed note: interval/due thresholds don't apply, since a
            // new note is always due.
            const srType = String(frontmatter["sr-type"] ?? settings.defaultNoteType);
            if (!["standard", "periodic", "geometric"].includes(srType)) return;
            if (!typeEnabled(srType)) return;

            log_debug(`[AutoMarkReviewed] First review on edit for new note ${file.path}`);
            await this.saveReviewResponse(file, ReviewResponse.Good, false);
            return;
        }

        const interval = Number(frontmatter["sr-interval"]);
        const ease = Number(frontmatter["sr-ease"]);
        const type = ease < 0 ? "geometric" : ease === 0 ? "periodic" : "standard";
        if (!typeEnabled(type)) return;

        if (interval > settings.autoMarkReviewedThresholdDays) return;

        const daysUntilDue = window
            .moment(String(frontmatter["sr-due"]), DUE_DATE_FORMATS)
            .diff(window.moment().startOf("day"), "days");
        if (daysUntilDue > settings.autoMarkReviewedDueDateThresholdDays) return;

        log_debug(
            `[AutoMarkReviewed] Good review on edit for ${file.path} (interval=${interval}, daysUntilDue=${daysUntilDue})`,
        );
        await this.saveReviewResponse(file, ReviewResponse.Good, false);
    }

    // Plugin data & views

    async loadPluginData(): Promise<void> {
        const loaded = ((await this.loadData()) ?? {}) as Partial<PluginData>;
        const todayString = today();
        this.data = {
            settings: { ...DEFAULT_SETTINGS, ...loaded.settings },
            historyDeck: loaded.historyDeck ?? null,
            // Only today's postponements matter; drop the rest
            postponedOn: Object.fromEntries(
                Object.entries(loaded.postponedOn ?? {}).filter(([, day]) => day === todayString),
            ),
        };
    }

    async savePluginData(): Promise<void> {
        await this.saveData(this.data);
    }

    private async openDueTodayView(): Promise<void> {
        const existing = this.app.workspace.getLeavesOfType(DUE_TODAY_VIEW_TYPE);
        if (existing.length > 0) {
            await this.app.workspace.revealLeaf(existing[0]);
            return;
        }
        const leaf = this.app.workspace.getRightLeaf(false);
        if (leaf) {
            await leaf.setViewState({ type: DUE_TODAY_VIEW_TYPE, active: true });
        }
    }
}
