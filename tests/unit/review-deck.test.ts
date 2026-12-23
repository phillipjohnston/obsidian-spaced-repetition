import type { TFile } from "obsidian";

import { NoteTypes, ReviewDeck, SchedNote, noteTypeFromEase } from "src/review-deck";

const NOW = 1_000_000;

function file(path: string, mtime = 0): TFile {
    return { path, stat: { mtime } } as unknown as TFile;
}

function sched(path: string, dueUnix: number, ease = 250, interval = 1): SchedNote {
    return {
        note: file(path),
        dueUnix,
        ease,
        noteType: noteTypeFromEase(ease),
        interval,
        rebalance: true,
    };
}

function deckWith(scheduled: SchedNote[], fresh: TFile[] = []): ReviewDeck {
    const deck = new ReviewDeck("#review");
    deck.scheduledNotes = scheduled;
    deck.newNotes = fresh;
    deck.sort();
    return deck;
}

afterEach(() => jest.restoreAllMocks());

test("noteTypeFromEase", () => {
    expect(noteTypeFromEase(-2)).toBe(NoteTypes.GEOMETRIC);
    expect(noteTypeFromEase(0)).toBe(NoteTypes.PERIODIC);
    expect(noteTypeFromEase(250)).toBe(NoteTypes.STANDARD);
});

describe("sorting", () => {
    test("scheduled notes sort by due date, then ease, then longest interval", () => {
        const deck = deckWith([
            sched("c", 20),
            sched("b", 10, 250, 5),
            sched("a", 10, 250, 9),
            sched("geo", 10, -2, 1),
        ]);
        expect(deck.scheduledNotes.map((sn) => sn.note.path)).toEqual(["geo", "a", "b", "c"]);
    });

    test("new notes sort newest-modified first", () => {
        const deck = deckWith([], [file("old", 1), file("new", 3), file("mid", 2)]);
        expect(deck.newNotes.map((f) => f.path)).toEqual(["new", "mid", "old"]);
    });
});

describe("due notes", () => {
    test("dueNotes is the prefix of notes due at or before now", () => {
        const deck = deckWith([sched("a", NOW - 10), sched("b", NOW), sched("c", NOW + 1)]);
        expect(deck.dueNotes(NOW).map((sn) => sn.note.path)).toEqual(["a", "b"]);
        expect(deck.dueCount(NOW)).toBe(2);
    });

    test("all notes due", () => {
        const deck = deckWith([sched("a", NOW - 10), sched("b", NOW - 5)]);
        expect(deck.dueCount(NOW)).toBe(2);
    });

    test("defaults to the current time", () => {
        const deck = deckWith([sched("past", 0), sched("future", Date.now() + 1e9)]);
        expect(deck.dueCount()).toBe(1);
        expect(deck.nextNote()?.path).toBe("past");
    });
});

describe("membership", () => {
    test("hasNote, removeNote and isEmpty", () => {
        const deck = deckWith([sched("a", NOW)], [file("n")]);
        expect(deck.isEmpty).toBe(false);
        expect(deck.hasNote("a")).toBe(true);
        expect(deck.hasNote("n")).toBe(true);
        expect(deck.hasNote("x")).toBe(false);

        deck.removeNote("a");
        deck.removeNote("n");
        expect(deck.hasNote("a")).toBe(false);
        expect(deck.isEmpty).toBe(true);
    });
});

describe("nextNote", () => {
    test("returns due notes in due order before new notes", () => {
        const deck = deckWith([sched("later", NOW - 1), sched("first", NOW - 5)], [file("n")]);
        expect(deck.nextNote(false, NOW)?.path).toBe("first");
    });

    test("advances naturally once a reviewed note is no longer due", () => {
        const deck = deckWith([sched("a", NOW - 3), sched("b", NOW - 2), sched("c", NOW - 1)]);
        expect(deck.nextNote(false, NOW)?.path).toBe("a");

        // Reviewing "a" pushes it into the future; "b" must come next (not "c")
        deck.removeNote("a");
        deck.scheduledNotes.push(sched("a", NOW + 1000));
        deck.sort();
        expect(deck.nextNote(false, NOW)?.path).toBe("b");
    });

    test("falls back to new notes when nothing is due", () => {
        const deck = deckWith([sched("future", NOW + 1)], [file("n")]);
        expect(deck.nextNote(false, NOW)?.path).toBe("n");
    });

    test("skipped notes are passed over, then wrap around", () => {
        const deck = deckWith([sched("a", NOW - 2), sched("b", NOW - 1)], [file("n")]);
        deck.skipped.add("a");
        expect(deck.nextNote(false, NOW)?.path).toBe("b");
        deck.skipped.add("b");
        expect(deck.nextNote(false, NOW)?.path).toBe("n");
        deck.skipped.add("n");
        // Everything skipped: start over
        expect(deck.nextNote(false, NOW)?.path).toBe("a");
        expect(deck.skipped.size).toBe(0);
    });

    test("returns null for an empty deck", () => {
        expect(deckWith([]).nextNote(false, NOW)).toBeNull();
    });

    test("random selection picks within the due pool", () => {
        const deck = deckWith([sched("a", NOW - 2), sched("b", NOW - 1)], [file("n")]);
        jest.spyOn(Math, "random").mockReturnValue(0.99);
        expect(deck.nextNote(true, NOW)?.path).toBe("b");
    });

    test("renameNote keeps the session's place", () => {
        const deck = deckWith([sched("a", NOW - 2), sched("b", NOW - 1)]);
        deck.lastOpened = "a";
        deck.skipped.add("a");
        deck.renameNote("a", "z");
        deck.renameNote("other", "unrelated");
        expect(deck.lastOpened).toBe("z");
        expect([...deck.skipped]).toEqual(["z"]);
    });

    test("startSession clears skip state", () => {
        const deck = deckWith([sched("a", NOW - 2)]);
        deck.skipped.add("a");
        deck.lastOpened = "a";
        deck.startSession();
        expect(deck.skipped.size).toBe(0);
        expect(deck.lastOpened).toBeNull();
    });
});
