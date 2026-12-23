// Works out what a review response does to a note's scheduling.

import type { Moment } from "moment";

import { dueToUnix, readScheduling, toNumber } from "src/note-utils";
import {
    ReviewResponse,
    calculateDueDate,
    doubleInterval,
    generatePostponeInterval,
    schedule,
} from "src/scheduling";
import { log_debug } from "src/logger";
import type { SRSettings } from "src/settings";

export interface ReviewOutcome {
    interval: number;
    ease: number;
    /** Next due date, YYYY-MM-DD */
    due: string;
    /** False for postponements and plain interval doubling, which aren't reviews. */
    marksReviewed: boolean;
}

/** Interval/ease for a note's first review, or null if `sr-type` is invalid. */
function initialScheduling(
    frontmatter: Record<string, unknown>,
    settings: SRSettings,
): { interval: number; ease: number } | null {
    const srType = frontmatter["sr-type"] ?? settings.defaultNoteType;

    if (srType === "geometric") {
        return { interval: 1, ease: -settings.geometricNoteFactor };
    }
    if (srType === "periodic") {
        const interval =
            toNumber(frontmatter["sr-interval"]) ?? settings.periodicNoteDefaultInterval;
        return { interval, ease: 0 };
    }
    if (srType === "standard") {
        return { interval: 1, ease: settings.baseEase };
    }
    return null;
}

/**
 * The scheduling that results from giving `response` to a note with this
 * frontmatter, or null if its `sr-type` is invalid.
 */
export function computeReview(
    frontmatter: Record<string, unknown>,
    response: ReviewResponse,
    settings: SRSettings,
    dueDates: Record<number, number>,
): ReviewOutcome | null {
    const current = readScheduling(frontmatter);
    const start = current ?? initialScheduling(frontmatter, settings);
    if (!start) return null;

    let { interval, ease } = start;
    let due: Moment;
    let marksReviewed = true;

    if (response === ReviewResponse.Postpone || response === ReviewResponse.PostponeLong) {
        // Jitter the postponement so postponed notes don't all land on the
        // same day. The note's own interval is left untouched.
        //  - Postpone: 10 days base, [-5, 5] variation
        //  - PostponeLong: 25 days base, [-7, 7] variation
        const postponeInterval =
            response === ReviewResponse.Postpone
                ? generatePostponeInterval(interval, 10, 5)
                : generatePostponeInterval(interval, 25, 7);
        due = calculateDueDate(postponeInterval, settings.scheduleWeekends);
        marksReviewed = false;
        log_debug("Postponing for " + postponeInterval + " days");
    } else if (
        response === ReviewResponse.DoubleInterval ||
        response === ReviewResponse.DoubleIntervalSchedule
    ) {
        interval = doubleInterval(interval, settings.maximumInterval);
        due = calculateDueDate(interval, settings.scheduleWeekends);
        marksReviewed = response === ReviewResponse.DoubleIntervalSchedule;
        log_debug("Doubling interval to " + interval + " days");
    } else {
        const dueUnix = current ? dueToUnix(current.due) : null;
        const delayBeforeReview = dueUnix === null ? 0 : Date.now() - dueUnix;
        ({ interval, ease } = schedule(
            response,
            interval,
            ease,
            delayBeforeReview,
            settings,
            dueDates,
        ));

        // Jitter first-time and geometric notes so they don't stack up on the
        // same days (geometric notes progress on identical sequences). The
        // jitter affects the due date only, not the stored interval.
        let intervalWithJitter = interval;
        if (!current || ease < 0) {
            const variationWindow = ease < 0 ? 10 : 5;
            const jitter = Math.round(Math.random() * variationWindow);
            log_debug("Adding jitter to note schedule: " + jitter);
            intervalWithJitter = interval + jitter;
        }
        due = calculateDueDate(intervalWithJitter, settings.scheduleWeekends);
    }

    return { interval, ease, due: due.format("YYYY-MM-DD"), marksReviewed };
}
