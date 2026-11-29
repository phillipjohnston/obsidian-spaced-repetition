import {
    hasScheduling,
    isPathIgnored,
    isPathInFolder,
    matchingReviewTags,
    parseTagList,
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

test("hasScheduling requires all three fields", () => {
    expect(hasScheduling({ "sr-due": "2024-01-01", "sr-interval": 1, "sr-ease": 250 })).toBe(true);
    expect(hasScheduling({ "sr-due": "2024-01-01", "sr-interval": 1 })).toBe(false);
    expect(hasScheduling({})).toBe(false);
});

test("parseTagList normalizes whitespace and leading #", () => {
    expect(parseTagList("  #review  draft\n#a/b  ")).toEqual(["#review", "#draft", "#a/b"]);
    expect(parseTagList("")).toEqual([]);
});
