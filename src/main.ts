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
import { ReviewResponse } from "src/scheduling";
import { ReviewOutcome, computeReview } from "src/review";
import { ReviewDeck, SchedNote, noteTypeFromEase } from "src/review-deck";
import { ReviewDeckSelectionModal } from "src/deck-modal";
import { RescheduleOptions, formatDate, planDates, selectBacklog } from "src/reschedule";
import { RescheduleBacklogModal } from "src/reschedule-modal";
import {
    NO_REBALANCE_TAG,
    dueToUnix,
    isPathIgnored,
    isPathInFolder,
    matchingReviewTags,
    readScheduling,
} from "src/note-utils";
import { t } from "src/lang/helpers";
import { appIcon } from "src/icons/appicon";
import {
    CACHE_VERSION,
    CacheFile,
    CachedNote,
    CachedScheduling,
    ReviewCache,
    sameContent,
} from "src/cache";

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

/** Thrown inside a frontmatter edit to leave the note untouched. */
class EditAborted extends Error {}

function toSchedNote(file: TFile, scheduling: CachedScheduling): SchedNote {
    return {
        note: file,
        // An unreadable due date counts as due now, so the note gets seen. (NaN
        // would break the due-date ordering of the whole deck.)
        dueUnix: dueToUnix(scheduling.srDue) ?? 0,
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
    private cacheFile!: CacheFile;

    private startupTimer = 0;
    private unloaded = false;

    /** Paths the plugin just wrote to, mapped to when the suppression expires. */
    private selfWrites = new Map<string, number>();

    async onload(): Promise<void> {
        await this.loadPluginData();
        this.cacheFile = new CacheFile(
            this.app.vault.adapter,
            `${this.manifest.dir}/cache.json`,
            () => this.cache,
        );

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
                await this.cacheFile.delete();
                await this.sync(true);
                await this.cacheFile.flush();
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
            if (this.unloaded) return;
            this.startupTimer = window.setTimeout(() => void this.sync(), 2000);
        });

        // Notes become due at midnight without any vault event
        let lastDay = today();
        this.registerInterval(
            window.setInterval(() => {
                if (today() === lastDay) return;
                lastDay = today();
                this.refreshUI();
            }, 60_000),
        );
    }

    onunload(): void {
        this.unloaded = true;
        window.clearTimeout(this.startupTimer);
        void this.cacheFile.flush();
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
            if (leaf.view instanceof DueTodayView) leaf.view.requestRedraw();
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

    /**
     * Bring the cache and decks in line with the vault, including changes made
     * while Obsidian was closed (e.g. synced from another device).
     */
    async sync(forceFullRebuild = false): Promise<void> {
        const startTime = Date.now();

        if (forceFullRebuild) {
            this.cache = null;
        } else if (!this.cache) {
            const loaded = await this.cacheFile.load();
            if (this.unloaded) return;
            // Another sync may have finished in the meantime; its cache is newer
            this.cache ??= loaded;
        }
        if (this.cache && !this.cacheMatchesSettings(this.cache)) {
            log_debug("[Cache] Settings changed, rebuilding");
            this.cache = null;
        }

        // Every entry is rebuilt from Obsidian's in-memory metadata. That is fast,
        // and an entry that was wrong when it was saved doesn't stay wrong, as it
        // would if entries with an unchanged mtime were trusted. The saved entry
        // stands in for files Obsidian hasn't indexed yet; a "changed" event
        // follows for those.
        const previous = this.cache?.notes ?? {};
        const notes: Record<string, CachedNote> = {};
        let changes = 0;
        for (const file of this.app.vault.getMarkdownFiles()) {
            if (this.isFileIgnored(file.path)) continue;
            const old = previous[file.path];
            const entry = this.buildCachedNote(file) ?? old;
            if (!entry) continue;
            notes[file.path] = entry;
            if (!old || !sameContent(old, entry)) changes++;
        }
        for (const path of Object.keys(previous)) {
            if (!(path in notes)) changes++;
        }

        const { tagsToReview, noteFoldersToIgnore } = this.data.settings;
        this.cache = {
            version: CACHE_VERSION,
            notes,
            settings: {
                tagsToReview: [...tagsToReview],
                noteFoldersToIgnore: [...noteFoldersToIgnore],
            },
            lastUpdate: this.cache?.lastUpdate ?? Date.now(),
        };

        this.rebuildDecks();
        if (changes > 0) this.cacheFile.saveLater();

        log_debug(`[Sync] ${changes} notes changed; completed in ${Date.now() - startTime}ms`);
        this.refreshUI();
    }

    private cacheMatchesSettings(cache: ReviewCache): boolean {
        const sameSet = (a: string[], b: string[]) =>
            a.length === b.length && [...a].sort().every((v, i) => v === [...b].sort()[i]);
        return (
            sameSet(cache.settings.tagsToReview, this.data.settings.tagsToReview) &&
            sameSet(cache.settings.noteFoldersToIgnore, this.data.settings.noteFoldersToIgnore)
        );
    }

    /** A note's cache entry, or null if Obsidian hasn't indexed the file yet. */
    private buildCachedNote(file: TFile): CachedNote | null {
        const fileCachedData = this.app.metadataCache.getFileCache(file);
        if (!fileCachedData) return null;
        const frontmatter: FrontMatterCache | Record<string, unknown> =
            fileCachedData.frontmatter ?? {};
        const tags = getAllTags(fileCachedData) ?? [];

        const current = readScheduling(frontmatter);
        const scheduling: CachedScheduling | null = current && {
            srDue: current.due,
            srInterval: current.interval,
            srEase: current.ease,
            noteType: noteTypeFromEase(current.ease),
            rebalance: !tags.includes(NO_REBALANCE_TAG),
        };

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

    /** Rebuild one note's cache entry and deck placement. Returns true if the decks changed. */
    private refreshNote(file: TFile): boolean {
        if (!this.cache) return false;
        const { notes } = this.cache;
        const previous = notes[file.path] ?? null;

        const ignored = this.isFileIgnored(file.path);
        const cached = ignored ? null : this.buildCachedNote(file);
        if (cached) {
            notes[file.path] = cached;
            if (previous && sameContent(previous, cached)) return false;
        } else {
            // Not indexed yet: keep what we have until the "changed" event
            if (!previous || !ignored) return false;
            delete notes[file.path];
        }

        this.cacheFile.saveLater();
        if (!previous?.reviewTags.length && !cached?.reviewTags.length) return false;
        this.updateNoteInDecks(file.path, cached);
        return true;
    }

    private async onFileMetadataChanged(file: TFile): Promise<void> {
        if (!this.cache || file.extension !== "md") return;

        if (this.refreshNote(file)) this.refreshUI();

        if (this.consumeSelfWrite(file.path)) return;
        await this.maybeAutoReviewOnEdit(file);
    }

    private onFileDeleted(file: TFile): void {
        const entry = this.cache?.notes[file.path];
        if (!this.cache || !entry) return;
        delete this.cache.notes[file.path];
        this.cacheFile.saveLater();
        if (entry.reviewTags.length === 0) return;
        this.updateNoteInDecks(file.path, null);
        this.refreshUI();
    }

    private onFileRenamed(file: TFile, oldPath: string): void {
        if (!this.cache || file.extension !== "md") return;

        // Carry the entry over rather than relying on refreshNote alone: a rename
        // doesn't change the content, so if the metadata isn't available under the
        // new path yet, no "changed" event may come along to fill it in.
        const entry = this.cache.notes[oldPath];
        if (entry) {
            delete this.cache.notes[oldPath];
            this.updateNoteInDecks(oldPath, null);
            const moved = { ...entry, path: file.path };
            this.cache.notes[file.path] = moved;
            this.updateNoteInDecks(file.path, moved);
            this.cacheFile.saveLater();
        }
        for (const deck of [...Object.values(this.reviewDecks), ...Object.values(this.tempDecks)]) {
            deck.renameNote(oldPath, file.path);
        }
        if (oldPath in this.data.postponedOn) {
            this.data.postponedOn[file.path] = this.data.postponedOn[oldPath];
            delete this.data.postponedOn[oldPath];
            void this.savePluginData();
        }
        const changed = this.refreshNote(file);
        if (changed || entry?.reviewTags.length) this.refreshUI();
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

    /**
     * Edit a note's frontmatter from its content on disk (the metadata cache can
     * lag behind). If `edit` throws, the note is left untouched and the error is
     * passed on.
     */
    private async editFrontmatter<T>(
        file: TFile,
        edit: (frontmatter: Record<string, unknown>) => T,
    ): Promise<T> {
        let result!: T;
        this.markSelfWrite(file.path);
        try {
            await this.app.fileManager.processFrontMatter(
                file,
                (frontmatter: Record<string, unknown>) => {
                    result = edit(frontmatter);
                },
            );
        } catch (error) {
            this.selfWrites.delete(file.path);
            throw error;
        }
        return result;
    }

    private reportEditError(file: TFile, error: unknown): void {
        if (!(error instanceof EditAborted)) {
            console.error(`[Note Review] Could not update ${file.path}`, error);
            new Notice(`Could not update "${file.basename}": ${errorMessage(error)}`);
        } else if (error.message) {
            new Notice(error.message);
        }
    }

    async saveReviewResponse(
        note: TFile,
        response: ReviewResponse,
        trigger: "user" | "edit" = "user",
    ): Promise<void> {
        if (this.isFileIgnored(note.path)) {
            new Notice(t("NOTE_IN_IGNORED_FOLDER"));
            return;
        }

        const tags = getAllTags(this.app.metadataCache.getFileCache(note) ?? {}) ?? [];
        const reviewTags = matchingReviewTags(tags, this.data.settings.tagsToReview);
        if (reviewTags.length === 0) {
            new Notice(t("PLEASE_TAG_NOTE"));
            return;
        }

        const todayString = today();
        const dueDates = this.dueDatesHistogram();
        let outcome: ReviewOutcome;
        try {
            outcome = await this.editFrontmatter(note, (fm) => {
                // Reviewed while this edit was still being indexed
                if (trigger === "edit" && fm["reviewed"] === todayString) throw new EditAborted();

                const result = computeReview(fm, response, this.data.settings, dueDates);
                if (!result) {
                    throw new EditAborted(
                        "sr-type attribute can only be standard, geometric or periodic",
                    );
                }
                fm["sr-interval"] = result.interval;
                fm["sr-due"] = result.due;
                fm["sr-ease"] = result.ease;
                if (result.marksReviewed) {
                    fm["reviewed"] = todayString;
                }
                return result;
            });
        } catch (error) {
            this.reportEditError(note, error);
            return;
        }

        // A postponement blocks auto-review for the rest of the day; a real
        // review clears it.
        const wasPostponed = note.path in this.data.postponedOn;
        if (!outcome.marksReviewed) {
            this.data.postponedOn[note.path] = todayString;
            await this.savePluginData();
        } else if (wasPostponed) {
            delete this.data.postponedOn[note.path];
            await this.savePluginData();
        }

        // Update cache and decks right away (the metadata event arrives later)
        if (this.cache) {
            const cached: CachedNote = {
                path: note.path,
                tags,
                reviewTags,
                scheduling: {
                    srDue: outcome.due,
                    srInterval: outcome.interval,
                    srEase: outcome.ease,
                    noteType: noteTypeFromEase(outcome.ease),
                    rebalance: !tags.includes(NO_REBALANCE_TAG),
                },
                mtime: note.stat.mtime,
            };
            this.cache.notes[note.path] = cached;
            this.updateNoteInDecks(note.path, cached);
            this.cacheFile.saveLater();
        }

        new Notice(t("RESPONSE_RECEIVED"));
        this.refreshUI();

        const deck = this.getDeck(this.lastSelectedReviewDeck);
        if (
            trigger === "user" &&
            this.data.settings.autoNextNote &&
            deck &&
            deck.lastOpened === note.path &&
            this.lastSelectedReviewDeck !== null
        ) {
            await this.reviewNextNote(this.lastSelectedReviewDeck);
        }
    }

    async resetNoteReview(note: TFile): Promise<void> {
        // Goes through editFrontmatter so the reset isn't taken for a user edit,
        // which would auto-review the note and schedule it again straight away.
        try {
            await this.editFrontmatter(note, (frontmatter) => {
                for (const key of Object.keys(frontmatter)) {
                    if (key.startsWith("sr-")) {
                        delete frontmatter[key];
                    }
                }
            });
        } catch (error) {
            this.reportEditError(note, error);
            return;
        }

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

        let changedMeanwhile = 0;
        const failed: string[] = [];
        for (let i = 0; i < notes.length; i++) {
            const { note: file, dueUnix } = notes[i];
            const dueString = formatDate(dates[i]);

            try {
                await this.editFrontmatter(file, (fm) => {
                    // A long run overlaps with other work: don't overwrite a date
                    // that has changed since the backlog was collected.
                    const current = readScheduling(fm);
                    if (!current || (dueToUnix(current.due) ?? 0) !== dueUnix) {
                        throw new EditAborted();
                    }
                    fm["sr-due"] = dueString;
                });
            } catch (error) {
                if (error instanceof EditAborted) {
                    changedMeanwhile++;
                } else {
                    console.error(`[Note Review] Could not reschedule ${file.path}`, error);
                    failed.push(file.basename);
                }
                continue;
            }

            const cached = this.cache?.notes[file.path];
            if (cached?.scheduling) {
                cached.scheduling = { ...cached.scheduling, srDue: dueString };
                this.updateNoteInDecks(file.path, cached);
            }
            log_debug(`[Reschedule] ${file.path} -> ${dueString}`);
        }

        this.cacheFile.saveLater();
        this.refreshUI();

        let summary = `Rescheduled ${notes.length - changedMeanwhile - failed.length} notes`;
        if (changedMeanwhile > 0) {
            summary += `; skipped ${changedMeanwhile} that changed in the meantime`;
        }
        if (failed.length > 0) {
            summary += `; could not update ${failed.length}: ${failed.slice(0, 5).join(", ")}`;
            if (failed.length > 5) summary += "…";
        }
        new Notice(summary);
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

        const scheduling = readScheduling(frontmatter);
        if (!scheduling) {
            // Never-reviewed note: interval/due thresholds don't apply, since a
            // new note is always due.
            const srType = String(frontmatter["sr-type"] ?? settings.defaultNoteType);
            if (!["standard", "periodic", "geometric"].includes(srType)) return;
            if (!typeEnabled(srType)) return;

            log_debug(`[AutoMarkReviewed] First review on edit for new note ${file.path}`);
            await this.saveReviewResponse(file, ReviewResponse.Good, "edit");
            return;
        }

        const { due, interval, ease } = scheduling;
        const type = ease < 0 ? "geometric" : ease === 0 ? "periodic" : "standard";
        if (!typeEnabled(type)) return;

        if (interval > settings.autoMarkReviewedThresholdDays) return;

        const daysUntilDue = window
            .moment(dueToUnix(due) ?? 0)
            .diff(window.moment().startOf("day"), "days");
        if (daysUntilDue > settings.autoMarkReviewedDueDateThresholdDays) return;

        log_debug(
            `[AutoMarkReviewed] Good review on edit for ${file.path} (interval=${interval}, daysUntilDue=${daysUntilDue})`,
        );
        await this.saveReviewResponse(file, ReviewResponse.Good, "edit");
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
