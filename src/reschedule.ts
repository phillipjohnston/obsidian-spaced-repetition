import { ReviewDeck, NoteTypes, SchedNote } from "src/review-deck";

// TODO: reschedule future weekend due dates
// TODO: reschedule what's due today (workaround: just wait until past due)
// TODO: balance due in the future

export interface RescheduleOptions {
    /** Deck key, or "all" */
    deck: string;
    noteType: NoteTypes;
    days: number;
    includeWeekends: boolean;
    minInterval: number | null;
    maxInterval: number | null;
}

/** Calendar-day arithmetic (DST-safe, unlike adding multiples of 24h). */
function addCalendarDays(date: Date, days: number): Date {
    const result = new Date(date);
    result.setDate(result.getDate() + days);
    return result;
}

export function rescheduleDate(date: Date, days: number, includeWeekends: boolean): Date {
    if (includeWeekends) {
        return addCalendarDays(date, days);
    }

    let remaining = days;
    let result = date;
    while (remaining > 0) {
        result = addCalendarDays(result, 1);
        const day = result.getDay();
        if (day !== 0 && day !== 6) {
            remaining--;
        }
    }
    return result;
}

export function formatDate(date: Date): string {
    const year = date.getFullYear();
    const month = (1 + date.getMonth()).toString().padStart(2, "0");
    const day = date.getDate().toString().padStart(2, "0");
    return `${year}-${month}-${day}`;
}

/**
 * Collect past-due notes (due before `todayUnix`) matching the options. A note
 * that appears in several decks is only returned once.
 */
export function selectBacklog(
    decks: Record<string, ReviewDeck>,
    options: RescheduleOptions,
    todayUnix: number,
): SchedNote[] {
    const keys = options.deck === "all" ? Object.keys(decks) : [options.deck];
    const seen = new Set<string>();
    const selected: SchedNote[] = [];

    for (const key of keys) {
        const deck = decks[key];
        if (!deck) continue;

        for (const sn of deck.scheduledNotes) {
            if (sn.dueUnix >= todayUnix) break; // sorted by due date
            if (seen.has(sn.note.path)) continue;
            if (!sn.rebalance) continue;
            if (options.noteType !== NoteTypes.ALL && sn.noteType !== options.noteType) continue;
            if (options.minInterval !== null && sn.interval < options.minInterval) continue;
            if (options.maxInterval !== null && sn.interval > options.maxInterval) continue;

            seen.add(sn.note.path);
            selected.push(sn);
        }
    }

    return selected;
}

/**
 * Spread `count` notes evenly over the next `days` days (starting tomorrow).
 * Any remainder is distributed one per day starting again from day one.
 */
export function planDates(
    count: number,
    days: number,
    includeWeekends: boolean,
    today: Date,
): Date[] {
    if (days < 1) return [];

    const dates: Date[] = [];
    let perDay = Math.max(1, Math.floor(count / days));
    let dayOffset = 1;
    let addedToday = 0;

    for (let i = 0; i < count; i++) {
        dates.push(rescheduleDate(today, dayOffset, includeWeekends));

        addedToday++;
        if (addedToday === perDay) {
            dayOffset++;
            addedToday = 0;
            if (dayOffset > days) {
                perDay = 1;
                dayOffset = 1;
            }
        }
    }

    return dates;
}
