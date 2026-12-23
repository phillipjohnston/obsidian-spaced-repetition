import moment from "moment";

import {
    dueToUnix,
    isPathIgnored,
    isPathInFolder,
    matchingReviewTags,
    parseTagList,
    readScheduling,
} from "src/note-utils";

describe("isPathInFolder / isPathIgnored", () => {
    test("respects path boundaries", () => {
        expect(isPathInFolder("Archive/note.md", "Archive")).toBe(true);
        expect(isPathInFolder("Archive/sub/note.md", "Archive/")).toBe(true);
        expect(isPathInFolder("Archive", "Archive")).toBe(true);
        expect(isPathInFolder("Archive 2/note.md", "Archive")).toBe(false);
        expect(isPathInFolder("ArchiveNote.md", "Archive")).toBe(false);
    });

    test("blank folder entries match nothing", () => {
        expect(isPathInFolder("note.md", "")).toBe(false);
        expect(isPathInFolder("note.md", " / ")).toBe(false);
    });

    test("any ignored folder matches", () => {
        expect(isPathIgnored("b/x.md", ["a", "b"])).toBe(true);
        expect(isPathIgnored("c/x.md", ["a", "b"])).toBe(false);
        expect(isPathIgnored("c/x.md", [])).toBe(false);
    });
});

test("matchingReviewTags matches exact and child tags only", () => {
    const tags = ["#review/math", "#reviewing", "#draft"];
    expect(matchingReviewTags(tags, ["#review", "#draft", "#other"])).toEqual([
        "#review",
        "#draft",
    ]);
});

describe("readScheduling", () => {
    const read = (due: unknown, interval: unknown, ease: unknown) =>
        readScheduling({ "sr-due": due, "sr-interval": interval, "sr-ease": ease });

    test("requires all three fields", () => {
        expect(read("2024-01-01", 1, 250)).toEqual({ due: "2024-01-01", interval: 1, ease: 250 });
        expect(readScheduling({ "sr-due": "2024-01-01", "sr-interval": 1 })).toBeNull();
        expect(readScheduling({ "sr-interval": 1, "sr-ease": 250 })).toBeNull();
        expect(readScheduling({})).toBeNull();
    });

    test("accepts quoted numbers, rejects anything that isn't a number", () => {
        expect(read("2024-01-01", "30.2", "-2.91")).toMatchObject({ interval: 30.2, ease: -2.91 });
        for (const bad of [null, "", "abc", true, Number.NaN, Infinity]) {
            expect(read("2024-01-01", bad, 250)).toBeNull();
            expect(read("2024-01-01", 1, bad)).toBeNull();
        }
    });
});

describe("dueToUnix", () => {
    beforeAll(() => {
        (window as unknown as { moment: typeof moment }).moment = moment;
    });

    test("reads every supported format as local midnight", () => {
        const expected = new Date(2024, 0, 10).getTime();
        expect(dueToUnix("2024-01-10")).toBe(expected);
        expect(dueToUnix("10-01-2024")).toBe(expected);
        expect(dueToUnix("Wed Jan 10 2024")).toBe(expected);
    });

    test("is null for anything that isn't a date", () => {
        for (const bad of ["", "null", "soon", "2024-02-31"]) expect(dueToUnix(bad)).toBeNull();
    });
});

test("parseTagList normalizes whitespace and leading #", () => {
    expect(parseTagList("  #review  draft\n#a/b  ")).toEqual(["#review", "#draft", "#a/b"]);
    expect(parseTagList("")).toEqual([]);
});
