import type { Moment } from "moment";

import { SRSettings } from "src/settings";

export enum ReviewResponse {
    Easy,
    Good,
    Hard,
    Reset,
    Postpone,
    PostponeLong,
    DoubleInterval,
    DoubleIntervalSchedule,
}

function hasFractionalPart(num: number): boolean {
    return num !== Math.floor(num);
}

function getFractionalPart(num: number): number {
    return num - Math.floor(num);
}

/**
 * Whole days plus the day-of-week fraction, without the binary floating-point
 * residue the bare sum can leave (e.g. 14.399999999999999 for 14.4).
 */
function withFractionalPart(wholeDays: number, fractional: number): number {
    return Math.round((wholeDays + fractional) * 1e6) / 1e6;
}

/* Convert from the note interval mapping to Date/window.moment
 * expectations
 * - .0 === Sunday
 * - .1 === Sunday
 * - .2 === Monday
 * - .3 === Tuesday
 * - .4 === Wednesday
 * - .5 === Thursday
 * - .6 === Friday
 * - .7 === Saturday
 * - .8 === Sunday
 * - .9 === Sunday
 */
function normalizeDay(input_day: number): number {
    if (input_day === 0) {
        return 0;
    } else if (input_day >= 1 && input_day <= 7) {
        return input_day - 1;
    } else {
        return 0;
    }
}

function adjustToTargetDate(date: Moment, targetDay: number): Moment {
    const currentDay = date.day();
    const offset = targetDay - currentDay;

    if (offset > 0) {
        date = date.add(offset, "days");
    } else if (offset < 0) {
        date = date.add(7 + offset, "days");
    }

    return date;
}

export function calculateDueDate(interval: number, schedule_weekends = true): Moment {
    const now = window.moment(Date.now());

    let dueDate = now.add(Math.floor(interval), "days");

    if (hasFractionalPart(interval)) {
        // Note that target day via interval takes priority over weekend
        // scheduling options
        const target_day = normalizeDay(Math.round(getFractionalPart(interval) * 10));
        dueDate = adjustToTargetDate(dueDate, target_day);
    } else if (!schedule_weekends && (dueDate.day() === 0 || dueDate.day() === 6)) {
        // Generate a random weekday choice (rather than stacking everything
        // on a Monday or Tuesday). Though short intervals WILL land
        // on Monday rather than being pushed super far out.

        let targetWeekday = 1;
        if (interval > 7) {
            targetWeekday = Math.floor(Math.random() * 5) + 1;
        }
        dueDate = adjustToTargetDate(dueDate, targetWeekday);
    }

    return dueDate;
}

// Interval is the note's default interval, which is currently used for fractional part
// Postpone base is the starting number for the postponement random date generation
// Postpone_window represents variation around the postpone date.
//  e.g., a window of 5 means a random option of [-5, 5] days offset from the base.
export function generatePostponeInterval(
    interval: number,
    postpone_base: number,
    postpone_window: number,
): number {
    let postpone_interval =
        postpone_base + Math.round(Math.random() * (2 * postpone_window) - postpone_window);
    postpone_interval += getFractionalPart(interval);
    return postpone_interval;
}

/** Double the whole days of an interval, keeping its day-of-week fraction. */
export function doubleInterval(interval: number, maximumInterval: number): number {
    const doubled = withFractionalPart(Math.floor(interval) * 2, getFractionalPart(interval));
    return Math.min(doubled, maximumInterval);
}

export function schedule(
    response: ReviewResponse,
    interval: number,
    ease: number,
    delayBeforeReview: number,
    settingsObj: SRSettings,
    dueDates?: Record<number, number>,
): Record<string, number> {
    delayBeforeReview = Math.max(0, Math.floor(delayBeforeReview / (24 * 3600 * 1000)));

    // This represents normal SRS behavior
    if (ease > 0) {
        if (response === ReviewResponse.Easy) {
            ease += 20;
            interval = ((interval + delayBeforeReview) * ease) / 100;
            interval *= settingsObj.easyBonus;
        } else if (response === ReviewResponse.Good) {
            interval = ((interval + delayBeforeReview / 2) * ease) / 100;
        } else if (response === ReviewResponse.Hard) {
            ease = Math.max(130, ease - 20);
            interval = Math.max(
                1,
                (interval + delayBeforeReview / 4) * settingsObj.lapsesIntervalChange,
            );
        }

        // replaces random fuzz with load balancing over the fuzz interval
        if (dueDates !== undefined) {
            // Never below one day: 0 means "due again today", and a stored
            // interval of 0 stays 0 however often it is multiplied.
            interval = Math.max(1, Math.round(interval));
            if (!Object.prototype.hasOwnProperty.call(dueDates, interval)) {
                dueDates[interval] = 0;
            } else {
                // This code fuzzes for all intervals, not just > 4
                let fuzz = 0;
                if (interval < 7) fuzz = 1;
                else if (interval < 30) fuzz = Math.max(2, Math.floor(interval * 0.15));
                else fuzz = Math.max(4, Math.floor(interval * 0.05));

                const originalInterval = interval;
                outer: for (let i = 1; i <= fuzz; i++) {
                    for (const ivl of [originalInterval - i, originalInterval + i]) {
                        if (ivl < 1) continue;
                        if (!Object.prototype.hasOwnProperty.call(dueDates, ivl)) {
                            dueDates[ivl] = 0;
                            interval = ivl;
                            break outer;
                        }
                        if (dueDates[ivl] < dueDates[interval]) interval = ivl;
                    }
                }
            }

            dueDates[interval]++;
        }

        interval = Math.round(interval * 10) / 10;
    } else if (ease === 0) {
        // When ease is zero, we just review a note on a periodic basis.

        // Easy and hard adjust the periodic interval, but we have to be careful
        // to not adjust the fractional portion for days-of-the-week
        if (response === ReviewResponse.Easy) {
            const fractional = getFractionalPart(interval);
            interval = withFractionalPart(Math.round(Math.floor(interval) * 1.2), fractional);
        } else if (response === ReviewResponse.Hard) {
            const fractional = getFractionalPart(interval);
            interval = withFractionalPart(Math.round(Math.floor(interval) * 0.5), fractional);
        }
    } else {
        // The goal here is a geometric series that allows for greatly increasing expansion of intervals
        // so that we reduce our iteration.
        // Idea comes from gwern: https://gwern.net/note/statistic#program-for-non-spaced-repetition-review-of-past-written-materials-for-serendipity-rediscovery-archive-revisiter
        // He uses a constant of 7.7238823216. This gives an expectation of four reviews over a 30 year period.
        // I wanted more than that, so I went lower, and trying 2.91 as the ratio for now.
        // I don't have a way to create this in code, so
        // He also uses a formula of next_review(iteration, ratio, initial_value) = a * (1-r^n) / (1-r)
        // But I went with a simpler implementation of r * a(n-1) as I don't currently have number
        // of iterations tracked, so his formula wouldn't work.

        // TBD: do we fuzz anti-srs?

        // For now, we're hacking on top of the existing idea of ease/interval.
        // ease will represent "ratio", and is expected to be negative to get into this logic loop,
        // so we must correct for that.
        // "interval" will be "a", the initial value (or previous iteration)

        // Response affects the ease
        // For most case, just review normal
        if (response === ReviewResponse.Easy) {
            ease *= 1.5;
        } else if (response === ReviewResponse.Hard) {
            ease *= 0.5;
        }

        // Special case for the first interval: we'll go to our planned initial review point
        if (interval === 1) {
            interval = settingsObj.geometricNoteFirstReviewInterval;
        } else {
            // The -1 multiplication is because ease is marked negative to
            // indicate a geometric progression.
            //
            // delayBeforeReview was removed from this calculation.
            // We DON'T want to incorporate delay before review
            // because we just want the interval to progress normally, rather than
            // increasing because there was a small delay in reviewing.
            const fractional = getFractionalPart(interval);
            interval = withFractionalPart(
                Math.floor(Math.floor(interval) * (-1 * ease)),
                fractional,
            );
        }
    }

    interval = Math.min(interval, settingsObj.maximumInterval);

    return { interval, ease };
}
