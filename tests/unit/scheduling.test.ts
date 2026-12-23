import { doubleInterval, schedule, ReviewResponse } from "src/scheduling";
import { DEFAULT_SETTINGS } from "src/settings";

test("Test reviewing with default settings", () => {
    expect(
        schedule(ReviewResponse.Easy, 1, DEFAULT_SETTINGS.baseEase, 0, DEFAULT_SETTINGS, {}),
    ).toEqual({
        ease: DEFAULT_SETTINGS.baseEase + 20,
        interval: 4,
    });

    expect(
        schedule(ReviewResponse.Good, 1, DEFAULT_SETTINGS.baseEase, 0, DEFAULT_SETTINGS, {}),
    ).toEqual({
        ease: DEFAULT_SETTINGS.baseEase,
        interval: 3,
    });

    expect(
        schedule(ReviewResponse.Hard, 1, DEFAULT_SETTINGS.baseEase, 0, DEFAULT_SETTINGS, {}),
    ).toEqual({
        ease: DEFAULT_SETTINGS.baseEase - 20,
        interval: 1,
    });
});

test("Test reviewing with default settings & delay", () => {
    const delay = 2 * 24 * 3600 * 1000; // two day delay
    expect(
        schedule(ReviewResponse.Easy, 10, DEFAULT_SETTINGS.baseEase, delay, DEFAULT_SETTINGS, {}),
    ).toEqual({
        ease: DEFAULT_SETTINGS.baseEase + 20,
        interval: 42,
    });

    expect(
        schedule(ReviewResponse.Good, 10, DEFAULT_SETTINGS.baseEase, delay, DEFAULT_SETTINGS, {}),
    ).toEqual({
        ease: DEFAULT_SETTINGS.baseEase,
        interval: 28,
    });

    expect(
        schedule(ReviewResponse.Hard, 10, DEFAULT_SETTINGS.baseEase, delay, DEFAULT_SETTINGS, {}),
    ).toEqual({
        ease: DEFAULT_SETTINGS.baseEase - 20,
        interval: 5,
    });
});

test("Test load balancing, small interval", () => {
    const dueDates = {
        0: 1,
        1: 1,
        2: 1,
        3: 4,
    };
    expect(
        schedule(ReviewResponse.Good, 1, DEFAULT_SETTINGS.baseEase, 0, DEFAULT_SETTINGS, dueDates),
    ).toEqual({
        ease: DEFAULT_SETTINGS.baseEase,
        interval: 4,
    });
    expect(dueDates).toEqual({
        0: 1,
        1: 1,
        2: 1,
        3: 4,
        4: 1,
    });
});

test("Test load balancing", () => {
    // interval < 7
    let dueDates: Record<number, number> = {
        5: 2,
    };
    expect(
        schedule(ReviewResponse.Good, 2, DEFAULT_SETTINGS.baseEase, 0, DEFAULT_SETTINGS, dueDates),
    ).toEqual({
        ease: DEFAULT_SETTINGS.baseEase,
        interval: 4,
    });
    expect(dueDates).toEqual({
        4: 1,
        5: 2,
    });

    // 7 <= interval < 30
    dueDates = {
        25: 2,
    };
    expect(
        schedule(ReviewResponse.Good, 10, DEFAULT_SETTINGS.baseEase, 0, DEFAULT_SETTINGS, dueDates),
    ).toEqual({
        ease: DEFAULT_SETTINGS.baseEase,
        interval: 24,
    });
    expect(dueDates).toEqual({
        24: 1,
        25: 2,
    });

    // interval >= 30
    dueDates = {
        2: 5,
        59: 8,
        60: 9,
        61: 3,
        62: 5,
        63: 4,
        64: 4,
        65: 8,
        66: 2,
        67: 10,
    };
    expect(
        schedule(ReviewResponse.Good, 25, DEFAULT_SETTINGS.baseEase, 0, DEFAULT_SETTINGS, dueDates),
    ).toEqual({
        ease: DEFAULT_SETTINGS.baseEase,
        interval: 66,
    });
    expect(dueDates).toEqual({
        2: 5,
        59: 8,
        60: 9,
        61: 3,
        62: 5,
        63: 4,
        64: 4,
        65: 8,
        66: 3,
        67: 10,
    });
});

test("Load balancing never picks an interval below one day", () => {
    // Day 0 is free and day 1 is not, but 0 would mean "due again today"
    const dueDates = { 1: 3, 2: 5 };
    expect(
        schedule(ReviewResponse.Hard, 1, DEFAULT_SETTINGS.baseEase, 0, DEFAULT_SETTINGS, dueDates),
    ).toEqual({ ease: DEFAULT_SETTINGS.baseEase - 20, interval: 1 });
    expect(dueDates).toEqual({ 1: 4, 2: 5 });
});

test("A stored interval of zero recovers on the next review", () => {
    expect(schedule(ReviewResponse.Good, 0, 230, 0, DEFAULT_SETTINGS, {})).toEqual({
        ease: 230,
        interval: 1,
    });
});

describe("doubleInterval", () => {
    test("doubles whole days", () => {
        expect(doubleInterval(30, 36525)).toBe(60);
        expect(doubleInterval(30, 50)).toBe(50);
    });

    test("keeps the day-of-week fraction", () => {
        expect(doubleInterval(30.2, 36525)).toBe(60.2);
        expect(doubleInterval(14.5, 36525)).toBe(28.5);
    });
});

test("Test standard note without load balancing", () => {
    // (1 * 250) / 100 = 2.5, kept to one decimal place
    expect(
        schedule(ReviewResponse.Good, 1, DEFAULT_SETTINGS.baseEase, 0, DEFAULT_SETTINGS),
    ).toEqual({
        ease: DEFAULT_SETTINGS.baseEase,
        interval: 2.5,
    });
});

test("Test responses that don't adjust a standard note", () => {
    expect(
        schedule(ReviewResponse.Postpone, 5, DEFAULT_SETTINGS.baseEase, 0, DEFAULT_SETTINGS),
    ).toEqual({
        ease: DEFAULT_SETTINGS.baseEase,
        interval: 5,
    });
});

test("Test maximum interval cap", () => {
    const settings = { ...DEFAULT_SETTINGS, maximumInterval: 5 };
    expect(schedule(ReviewResponse.Good, 10, settings.baseEase, 0, settings)).toEqual({
        ease: settings.baseEase,
        interval: 5,
    });
});

describe("Periodic notes (ease == 0)", () => {
    test("Good keeps the interval", () => {
        expect(schedule(ReviewResponse.Good, 10.3, 0, 0, DEFAULT_SETTINGS)).toEqual({
            ease: 0,
            interval: 10.3,
        });
    });

    test("Easy lengthens the interval, preserving the day-of-week fraction", () => {
        const result = schedule(ReviewResponse.Easy, 10.3, 0, 0, DEFAULT_SETTINGS);
        expect(result.ease).toEqual(0);
        expect(result.interval).toBeCloseTo(12.3);
    });

    test("Hard shortens the interval, preserving the day-of-week fraction", () => {
        const result = schedule(ReviewResponse.Hard, 10.3, 0, 0, DEFAULT_SETTINGS);
        expect(result.ease).toEqual(0);
        expect(result.interval).toBe(5.3);
    });

    test("The stored interval has no floating-point residue", () => {
        // 28.4 - 28 is 0.3999999999999986
        expect(schedule(ReviewResponse.Hard, 28.4, 0, 0, DEFAULT_SETTINGS).interval).toBe(14.4);
    });
});

describe("Geometric notes (ease < 0)", () => {
    test("First review goes to the configured initial interval", () => {
        expect(schedule(ReviewResponse.Good, 1, -2, 0, DEFAULT_SETTINGS)).toEqual({
            ease: -2,
            interval: DEFAULT_SETTINGS.geometricNoteFirstReviewInterval,
        });
    });

    test("Good multiplies the interval by the ratio", () => {
        expect(schedule(ReviewResponse.Good, 10, -2, 0, DEFAULT_SETTINGS)).toEqual({
            ease: -2,
            interval: 20,
        });
    });

    test("Easy increases the ratio", () => {
        expect(schedule(ReviewResponse.Easy, 10, -2, 0, DEFAULT_SETTINGS)).toEqual({
            ease: -3,
            interval: 30,
        });
    });

    test("Hard decreases the ratio, preserving the day-of-week fraction", () => {
        const result = schedule(ReviewResponse.Hard, 10.2, -2, 0, DEFAULT_SETTINGS);
        expect(result.ease).toEqual(-1);
        expect(result.interval).toBeCloseTo(10.2);
    });

    test("Delay before review does not affect the interval", () => {
        const delay = 5 * 24 * 3600 * 1000;
        expect(schedule(ReviewResponse.Good, 10, -2, delay, DEFAULT_SETTINGS)).toEqual({
            ease: -2,
            interval: 20,
        });
    });
});
