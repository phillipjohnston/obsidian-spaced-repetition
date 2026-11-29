import type { TFile } from "obsidian";

import { NoteTypes, ReviewDeck, SchedNote } from "src/review-deck";
import {
    RescheduleOptions,
    formatDate,
    planDates,
    rescheduleDate,
    selectBacklog,
} from "src/reschedule";

// Monday, 2024-01-01 local midnight
const MONDAY = new Date(2024, 0, 1);
const TODAY = MONDAY.getTime();

function sched(
    path: string,
    dueUnix: number,
    opts: Partial<Pick<SchedNote, "noteType" | "interval" | "rebalance">> = {},
): SchedNote {
    return {
        note: { path } as unknown as TFile,
        dueUnix,
        ease: 250,
        noteType: opts.noteType ?? NoteTypes.STANDARD,
        interval: opts.interval ?? 10,
        rebalance: opts.rebalance ?? true,
    };
}

function deck(name: string, notes: SchedNote[]): ReviewDeck {
    const d = new ReviewDeck(name);
    d.scheduledNotes = notes;
    d.sortScheduledNotes();
    return d;
}

const ALL: RescheduleOptions = {
    deck: "all",
    noteType: NoteTypes.ALL,
    days: 7,
    includeWeekends: true,
    minInterval: null,
    maxInterval: null,
};

describe("rescheduleDate", () => {
    test("includes weekends", () => {
        expect(formatDate(rescheduleDate(MONDAY, 6, true))).toBe("2024-01-07");
    });

    test("skips weekends", () => {
        // Mon + 5 weekdays = next Monday
        expect(formatDate(rescheduleDate(MONDAY, 5, false))).toBe("2024-01-08");
    });

    test("is calendar-day based across DST transitions", () => {
        // US DST ends 2024-11-03; adding 24h multiples from local midnight would
        // land on 23:00 the previous day in zones that observe it.
        const beforeDst = new Date(2024, 10, 2);
        expect(formatDate(rescheduleDate(beforeDst, 1, true))).toBe("2024-11-03");
        expect(formatDate(rescheduleDate(beforeDst, 2, true))).toBe("2024-11-04");
    });
});

test("formatDate zero-pads", () => {
    expect(formatDate(new Date(2024, 2, 5))).toBe("2024-03-05");
});

describe("planDates", () => {
    const fmt = (dates: Date[]) => dates.map(formatDate);

    test("spreads evenly and wraps the remainder", () => {
        expect(fmt(planDates(5, 2, true, MONDAY))).toEqual([
            "2024-01-02",
            "2024-01-02",
            "2024-01-03",
            "2024-01-03",
            "2024-01-02",
        ]);
    });

    test("fewer notes than days get one per day (not all on day one)", () => {
        expect(fmt(planDates(3, 7, true, MONDAY))).toEqual([
            "2024-01-02",
            "2024-01-03",
            "2024-01-04",
        ]);
    });

    test("invalid day counts plan nothing", () => {
        expect(planDates(3, 0, true, MONDAY)).toEqual([]);
    });
});

describe("selectBacklog", () => {
    test("only past-due notes, deduplicated across decks", () => {
        const shared = sched("shared", TODAY - 3);
        const decks = {
            "#a": deck("#a", [shared, sched("a1", TODAY - 1), sched("today", TODAY)]),
            "#b": deck("#b", [sched("shared", TODAY - 3), sched("b1", TODAY - 2)]),
        };
        const paths = selectBacklog(decks, ALL, TODAY).map((sn) => sn.note.path);
        expect(paths).toEqual(["shared", "a1", "b1"]);
    });

    test("filters by deck, type, rebalance and interval range", () => {
        const decks = {
            "#a": deck("#a", [
                sched("periodic", TODAY - 5, { noteType: NoteTypes.PERIODIC }),
                sched("pinned", TODAY - 4, { rebalance: false }),
                sched("short", TODAY - 3, { interval: 2 }),
                sched("long", TODAY - 2, { interval: 400 }),
                sched("ok", TODAY - 1, { interval: 30 }),
            ]),
            "#b": deck("#b", [sched("other", TODAY - 1)]),
        };
        const options: RescheduleOptions = {
            ...ALL,
            deck: "#a",
            noteType: NoteTypes.STANDARD,
            minInterval: 5,
            maxInterval: 365,
        };
        expect(selectBacklog(decks, options, TODAY).map((sn) => sn.note.path)).toEqual(["ok"]);
    });

    test("unknown deck yields nothing", () => {
        expect(selectBacklog({}, { ...ALL, deck: "#missing" }, TODAY)).toEqual([]);
    });
});
