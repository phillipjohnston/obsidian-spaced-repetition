import moment from "moment";

import { computeReview } from "src/review";
import { ReviewResponse } from "src/scheduling";
import { DEFAULT_SETTINGS, SRSettings } from "src/settings";

// Wednesday 2024-01-10, midday local time
const NOW = new Date(2024, 0, 10, 12, 0, 0);

const settings: SRSettings = { ...DEFAULT_SETTINGS, scheduleWeekends: true };

const review = (
    frontmatter: Record<string, unknown>,
    response = ReviewResponse.Good,
    overrides: Partial<SRSettings> = {},
) => computeReview(frontmatter, response, { ...settings, ...overrides }, {});

const scheduled = (due: unknown, interval: unknown = 10, ease: unknown = 0) => ({
    "sr-due": due,
    "sr-interval": interval,
    "sr-ease": ease,
});

beforeAll(() => {
    (window as unknown as { moment: typeof moment }).moment = moment;
});

beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
    jest.spyOn(Math, "random").mockReturnValue(0); // no jitter
});

afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
});

describe("first review", () => {
    test.each([
        ["standard", { interval: 3, ease: 250, due: "2024-01-13" }],
        ["geometric", { interval: 30, ease: -2.91, due: "2024-02-09" }],
        ["periodic", { interval: 30, ease: 0, due: "2024-02-09" }],
    ])("%s", (type, expected) => {
        expect(review({ "sr-type": type })).toEqual({ ...expected, marksReviewed: true });
    });

    test("sr-type is optional, but must be valid", () => {
        expect(review({}, ReviewResponse.Good, { defaultNoteType: "periodic" })?.ease).toBe(0);
        expect(review({ "sr-type": "weekly" })).toBeNull();
    });

    test("a periodic note can bring its own interval", () => {
        const periodic = (interval: unknown) =>
            review({ "sr-type": "periodic", "sr-interval": interval })?.interval;
        expect(periodic(15)).toBe(15);
        expect(periodic(null)).toBe(30); // left blank: the default applies
    });
});

describe("damaged scheduling never produces a damaged result", () => {
    test("an unreadable due date keeps the interval and ease", () => {
        for (const due of [null, "", "soon"]) {
            expect(review(scheduled(due, 10, 250))).toEqual({
                interval: 25,
                ease: 250,
                due: "2024-02-04",
                marksReviewed: true,
            });
        }
    });

    test("an unreadable interval or ease starts over", () => {
        for (const bad of [null, "", "abc", Number.NaN]) {
            expect(review(scheduled("2024-01-01", bad, 250))?.interval).toBe(3);
            expect(review(scheduled("2024-01-01", 10, bad))?.interval).toBe(3);
        }
    });
});

describe("responses that aren't reviews", () => {
    test("postponing moves the due date only", () => {
        jest.spyOn(Math, "random").mockReturnValue(0.5); // centre of the window
        expect(review(scheduled("2024-01-10"), ReviewResponse.Postpone)).toEqual({
            interval: 10,
            ease: 0,
            due: "2024-01-20",
            marksReviewed: false,
        });
        expect(review(scheduled("2024-01-10"), ReviewResponse.PostponeLong)?.due).toBe(
            "2024-02-04",
        );
    });

    test("doubling the interval, with and without marking the note reviewed", () => {
        const doubled = { interval: 20, ease: 0, due: "2024-01-30" };
        expect(review(scheduled("2024-01-10"), ReviewResponse.DoubleInterval)).toEqual({
            ...doubled,
            marksReviewed: false,
        });
        expect(review(scheduled("2024-01-10"), ReviewResponse.DoubleIntervalSchedule)).toEqual({
            ...doubled,
            marksReviewed: true,
        });
    });
});

test("geometric notes get up to 10 days of jitter, other first reviews up to 5", () => {
    jest.spyOn(Math, "random").mockReturnValue(1);
    expect(review(scheduled("2024-01-10", 10, -2))).toMatchObject({
        interval: 20,
        due: "2024-02-09",
    });
    expect(review({ "sr-type": "standard" })).toMatchObject({ interval: 3, due: "2024-01-18" });
    expect(review(scheduled("2024-01-10", 10, 0))).toMatchObject({ due: "2024-01-20" });
});
