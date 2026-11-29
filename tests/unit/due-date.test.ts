import moment from "moment";

import { calculateDueDate, generatePostponeInterval } from "src/scheduling";

// Monday, 2024-01-01 (local time)
const MONDAY = new Date(2024, 0, 1, 12, 0, 0);

const fmt = (m: moment.Moment) => m.format("YYYY-MM-DD ddd");

beforeAll(() => {
    (window as unknown as { moment: typeof moment }).moment = moment;
});

beforeEach(() => {
    jest.useFakeTimers().setSystemTime(MONDAY);
});

afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
});

describe("calculateDueDate", () => {
    test("whole interval with weekends allowed", () => {
        expect(fmt(calculateDueDate(3))).toEqual("2024-01-04 Thu");
        expect(fmt(calculateDueDate(5))).toEqual("2024-01-06 Sat");
    });

    test("weekday due date is unchanged when weekends are disabled", () => {
        expect(fmt(calculateDueDate(3, false))).toEqual("2024-01-04 Thu");
    });

    test("short interval landing on Saturday moves to Monday", () => {
        expect(fmt(calculateDueDate(5, false))).toEqual("2024-01-08 Mon");
    });

    test("short interval landing on Sunday moves to Monday", () => {
        expect(fmt(calculateDueDate(6, false))).toEqual("2024-01-08 Mon");
    });

    test("long interval landing on a weekend moves to a random weekday", () => {
        // floor(0.5 * 5) + 1 = 3 (Wednesday)
        jest.spyOn(Math, "random").mockReturnValue(0.5);
        expect(fmt(calculateDueDate(12, false))).toEqual("2024-01-17 Wed");
    });

    test("fractional part selects a later day of the week", () => {
        // 7 days -> Mon 01-08; .3 -> Tuesday
        expect(fmt(calculateDueDate(7.3))).toEqual("2024-01-09 Tue");
    });

    test("fractional part matching the current day leaves the date alone", () => {
        // .2 -> Monday
        expect(fmt(calculateDueDate(7.2))).toEqual("2024-01-08 Mon");
    });

    test("fractional part selecting an earlier weekday wraps to next week", () => {
        // 10 days -> Thu 01-11; .2 -> following Monday
        expect(fmt(calculateDueDate(10.2))).toEqual("2024-01-15 Mon");
    });

    test("out-of-range fractional digits map to Sunday", () => {
        // .9 and .8 -> Sunday
        expect(fmt(calculateDueDate(7.9))).toEqual("2024-01-14 Sun");
        expect(fmt(calculateDueDate(7.8))).toEqual("2024-01-14 Sun");
    });

    test("fractional part rounding to zero maps to Sunday", () => {
        expect(fmt(calculateDueDate(7.01))).toEqual("2024-01-14 Sun");
    });

    test("fractional target day takes priority over weekend avoidance", () => {
        // 5 days -> Sat 01-06; .1 -> Sunday, even though weekends are disabled
        expect(fmt(calculateDueDate(5.1, false))).toEqual("2024-01-07 Sun");
    });
});

describe("generatePostponeInterval", () => {
    test("centered random value yields the base interval", () => {
        jest.spyOn(Math, "random").mockReturnValue(0.5);
        expect(generatePostponeInterval(3, 10, 5)).toEqual(10);
    });

    test("random extremes span the window", () => {
        jest.spyOn(Math, "random").mockReturnValue(0);
        expect(generatePostponeInterval(3, 10, 5)).toEqual(5);
        jest.spyOn(Math, "random").mockReturnValue(1);
        expect(generatePostponeInterval(3, 10, 5)).toEqual(15);
    });

    test("preserves the fractional day-of-week part of the interval", () => {
        jest.spyOn(Math, "random").mockReturnValue(0.5);
        expect(generatePostponeInterval(3.4, 25, 7)).toBeCloseTo(25.4);
    });
});
