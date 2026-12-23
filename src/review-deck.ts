import type { TFile } from "obsidian";

export enum NoteTypes {
    ALL,
    STANDARD,
    PERIODIC,
    GEOMETRIC,
}

export function noteTypeFromEase(ease: number): NoteTypes {
    if (ease < 0) return NoteTypes.GEOMETRIC;
    if (ease === 0) return NoteTypes.PERIODIC;
    return NoteTypes.STANDARD;
}

export interface SchedNote {
    note: TFile;
    dueUnix: number;
    ease: number;
    noteType: NoteTypes;
    interval: number;
    rebalance: boolean;
}

export class ReviewDeck {
    public deckName: string;
    public newNotes: TFile[] = [];
    public scheduledNotes: SchedNote[] = [];
    /** Keys of the folders expanded in the Due Today pane. */
    public activeFolders = new Set<string>();

    /** Paths skipped during the current review session of this deck. */
    public skipped = new Set<string>();
    /** Path of the note this deck most recently opened for review. */
    public lastOpened: string | null = null;

    constructor(name: string) {
        this.deckName = name;
    }

    public get isEmpty(): boolean {
        return this.newNotes.length === 0 && this.scheduledNotes.length === 0;
    }

    public dueNotes(now: number = Date.now()): SchedNote[] {
        // scheduledNotes is sorted by due date, so due notes form a prefix
        const end = this.scheduledNotes.findIndex((sn) => sn.dueUnix > now);
        return end === -1 ? [...this.scheduledNotes] : this.scheduledNotes.slice(0, end);
    }

    public dueCount(now: number = Date.now()): number {
        return this.dueNotes(now).length;
    }

    public hasNote(path: string): boolean {
        return (
            this.newNotes.some((f) => f.path === path) ||
            this.scheduledNotes.some((sn) => sn.note.path === path)
        );
    }

    public removeNote(path: string): void {
        this.newNotes = this.newNotes.filter((f) => f.path !== path);
        this.scheduledNotes = this.scheduledNotes.filter((sn) => sn.note.path !== path);
    }

    /** Keep the review session's place when a note is renamed. */
    public renameNote(oldPath: string, newPath: string): void {
        if (this.lastOpened === oldPath) this.lastOpened = newPath;
        if (this.skipped.delete(oldPath)) this.skipped.add(newPath);
    }

    public startSession(): void {
        this.skipped.clear();
        this.lastOpened = null;
    }

    /**
     * Pick the next note to review: due notes first (in due order), then new
     * notes, ignoring notes skipped this session. If everything left has been
     * skipped, the skip list is cleared and selection wraps around.
     */
    public nextNote(random = false, now: number = Date.now()): TFile | null {
        const pick = (): TFile | null => {
            const due = this.dueNotes(now)
                .map((sn) => sn.note)
                .filter((f) => !this.skipped.has(f.path));
            const fresh = this.newNotes.filter((f) => !this.skipped.has(f.path));
            const pool = due.length > 0 ? due : fresh;
            if (pool.length === 0) return null;
            return random ? pool[Math.floor(Math.random() * pool.length)] : pool[0];
        };

        let next = pick();
        if (next === null && this.skipped.size > 0) {
            this.skipped.clear();
            next = pick();
        }
        return next;
    }

    public sortNewNotes(): void {
        // sort new notes by most recently modified (newest first)
        this.newNotes.sort((a: TFile, b: TFile) => b.stat.mtime - a.stat.mtime);
    }

    public sortScheduledNotes(): void {
        // sort scheduled notes by due date, then ease, then interval (longest first)
        this.scheduledNotes.sort(
            (a: SchedNote, b: SchedNote) =>
                a.dueUnix - b.dueUnix || a.ease - b.ease || b.interval - a.interval,
        );
    }

    public sort(): void {
        this.sortNewNotes();
        this.sortScheduledNotes();
    }
}
