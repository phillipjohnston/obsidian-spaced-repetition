import { t } from "src/lang/helpers";

test("returns plain strings as they are", () => {
    expect(t("DUE_TODAY_NEW")).toEqual("New");
});

test("fills in placeholders", () => {
    expect(t("NO_DECK_EXISTS", { deckName: "test" })).toEqual("No deck exists for test");
    expect(t("NO_DECK_EXISTS", { deckName: "`${1}`" })).toEqual("No deck exists for `${1}`");
});

test("leaves placeholders without a value visible", () => {
    expect(t("NO_DECK_EXISTS")).toEqual("No deck exists for ${deckName}");
});
