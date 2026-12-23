// Integration tests: the real plugin against the in-memory Obsidian fake in
// __mocks__/obsidian.ts.

import moment from "moment";
// The plugin's own `import "obsidian"` resolves to __mocks__/obsidian.ts; import
// it the same way so both share one module instance (and `instanceof` works).
import * as obsidian from "obsidian";

import { CACHE_VERSION } from "src/cache";
import type { ReviewCache } from "src/cache";
import SRPlugin from "src/main";
import { NoteTypes } from "src/review-deck";
import type { RescheduleOptions } from "src/reschedule";
import { ReviewResponse } from "src/scheduling";
import type { SRSettings } from "src/settings";
import type * as FakeObsidian from "./__mocks__/obsidian";

const { App, Notice, INDEX_DELAY_MS } = obsidian as unknown as typeof FakeObsidian;
type FakeApp = InstanceType<typeof App>;

/** Private plugin members exercised directly by these tests. */
interface PluginInternals {
    commands: Record<string, { callback: () => unknown }>;
    statusBarText: string;
    intervals: number[];
    saveData(data: unknown): Promise<void>;
    rescheduleBacklog(options: RescheduleOptions): Promise<void>;
}

// Wednesday 2024-01-10, midday local time
const NOW = new Date(2024, 0, 10, 12, 0, 0);
const TODAY = "2024-01-10";

const MANIFEST = { id: "obsidian-note-review", dir: ".obsidian/plugins/obsidian-note-review" };
const CACHE_PATH = `${MANIFEST.dir}/cache.json`;

const realTimers = [
    "nextTick",
    "setImmediate",
    "clearImmediate",
    "setInterval",
    "clearInterval",
    "setTimeout",
    "clearTimeout",
    "queueMicrotask",
] as const;

const plugins: SRPlugin[] = [];

beforeAll(() => {
    (window as unknown as { moment: typeof moment }).moment = moment;
});

beforeEach(() => {
    jest.useFakeTimers({ now: NOW, doNotFake: [...realTimers] });
    jest.spyOn(Math, "random").mockReturnValue(0); // no jitter
    Notice.messages = [];
});

afterEach(() => {
    for (const plugin of plugins.splice(0)) {
        for (const id of internals(plugin).intervals) window.clearInterval(id);
        plugin.onunload();
    }
    jest.useRealTimers();
    jest.restoreAllMocks();
});

/** Let pending async metadata indexing (and the resulting events) settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, INDEX_DELAY_MS * 4));

async function start(
    app: FakeApp,
    settings: Partial<SRSettings> = {},
    data: Record<string, unknown> | null = null,
): Promise<SRPlugin> {
    const plugin = new SRPlugin(app as never, MANIFEST as never);
    plugins.push(plugin);
    if (data) await internals(plugin).saveData(data);
    await plugin.onload();
    Object.assign(plugin.data.settings, { scheduleWeekends: true, ...settings });
    await plugin.sync();
    return plugin;
}

function writeCache(app: FakeApp, notes: ReviewCache["notes"]): Promise<void> {
    const cache: ReviewCache = {
        version: CACHE_VERSION,
        notes,
        settings: { tagsToReview: ["#review"], noteFoldersToIgnore: [] },
        lastUpdate: 0,
    };
    return app.vault.adapter.write(CACHE_PATH, JSON.stringify(cache));
}

const internals = (plugin: SRPlugin) => plugin as unknown as PluginInternals;
const statusBar = (plugin: SRPlugin) => internals(plugin).statusBarText;

async function run(plugin: SRPlugin, id: string): Promise<void> {
    const command = internals(plugin).commands[id];
    if (!command) throw new Error(`Unknown command ${id}`);
    await command.callback();
}

const scheduled = (due: string, interval = 5, ease = 250) => ({
    "sr-due": due,
    "sr-interval": interval,
    "sr-ease": ease,
});

describe("reviewing a new note (ported from the e2e suite)", () => {
    test.each([
        ["easy", 4, 270, "2024-01-14"],
        ["good", 3, 250, "2024-01-13"],
        ["hard", 1, 230, "2024-01-11"],
    ])("%s", async (response, interval, ease, due) => {
        const app = new App();
        app.addNote("note.md", { tags: ["#review"] });
        const plugin = await start(app);

        await run(plugin, "srs-note-review-open-note");
        expect(app.workspace.opened).toEqual(["note.md"]);

        await run(plugin, `srs-note-review-${response}`);
        expect(app.frontmatter("note.md")).toEqual({
            "sr-interval": interval,
            "sr-ease": ease,
            "sr-due": due,
            reviewed: TODAY,
        });
    });

    test("untagged notes are refused", async () => {
        const app = new App();
        app.addNote("note.md");
        const plugin = await start(app);
        app.workspace.activeFile = app.addNote("other.md");

        await run(plugin, "srs-note-review-good");
        expect(app.frontmatter("other.md")).toEqual({});
        expect(Notice.messages).toContain(
            "Please tag the note appropriately for reviewing (in settings).",
        );
    });

    test("a reviewed new note leaves the new queue instead of reopening", async () => {
        const app = new App();
        app.addNote("note.md", { tags: ["#review"] });
        const plugin = await start(app);

        await run(plugin, "srs-note-review-open-note");
        await run(plugin, "srs-note-review-good");
        await run(plugin, "srs-note-review-open-note");

        expect(app.workspace.opened).toEqual(["note.md"]);
        expect(Notice.messages).toContain("You're all caught up now :D.");
    });
});

describe("review navigation", () => {
    function threeDue(app: FakeApp) {
        app.addNote("a.md", { tags: ["#review"], frontmatter: scheduled("2024-01-07") });
        app.addNote("b.md", { tags: ["#review"], frontmatter: scheduled("2024-01-08") });
        app.addNote("c.md", { tags: ["#review"], frontmatter: scheduled("2024-01-09") });
    }

    test("auto-advance visits due notes in order without skipping", async () => {
        const app = new App();
        threeDue(app);
        const plugin = await start(app, { autoNextNote: true });

        await run(plugin, "srs-note-review-open-note");
        await run(plugin, "srs-note-review-good");
        await run(plugin, "srs-note-review-good");

        expect(app.workspace.opened).toEqual(["a.md", "b.md", "c.md"]);
    });

    test("skip moves through the deck and wraps around", async () => {
        const app = new App();
        threeDue(app);
        const plugin = await start(app);

        await run(plugin, "srs-note-review-open-note");
        await run(plugin, "srs-note-review-skip");
        await run(plugin, "srs-note-review-skip");
        await run(plugin, "srs-note-review-skip");

        expect(app.workspace.opened).toEqual(["a.md", "b.md", "c.md", "a.md"]);
    });

    test("renaming the note under review doesn't end the session", async () => {
        const app = new App();
        threeDue(app);
        const plugin = await start(app, { autoNextNote: true });

        await run(plugin, "srs-note-review-open-note");
        app.rename("a.md", "z.md");
        await run(plugin, "srs-note-review-good");

        expect(app.workspace.opened).toEqual(["a.md", "b.md"]);
    });

    test("status bar counts a note with two review tags once", async () => {
        const app = new App();
        app.addNote("both.md", {
            tags: ["#review", "#other"],
            frontmatter: scheduled("2024-01-01"),
        });
        app.addNote("future.md", { tags: ["#review"], frontmatter: scheduled("2024-02-01") });
        const plugin = await start(app, { tagsToReview: ["#review", "#other"] });
        await plugin.sync();

        expect(Object.keys(plugin.reviewDecks).sort()).toEqual(["#other", "#review"]);
        expect(statusBar(plugin)).toBe("All: 1 due");
    });

    test("temporary review decks don't leak into the tag decks", async () => {
        const app = new App();
        app.addNote("old.md", { tags: ["#review"], frontmatter: scheduled("2024-01-01", 200) });
        app.addNote("young.md", { tags: ["#review"], frontmatter: scheduled("2024-01-01", 3) });
        const plugin = await start(app);

        await run(plugin, "srs-note-review-high-interval");

        expect(app.workspace.opened).toEqual(["old.md"]);
        expect(Object.keys(plugin.reviewDecks)).toEqual(["#review"]);
        expect(statusBar(plugin)).toBe("High interval (180+ days): 1 due");
    });
});

describe("auto-review on edit", () => {
    test("editing a never-reviewed note gives it its first review", async () => {
        const app = new App();
        const file = app.addNote("note.md", { tags: ["#review"] });
        await start(app, { autoMarkReviewedStandard: true });
        app.workspace.activeFile = file;

        app.edit("note.md");
        await settle();

        expect(app.frontmatter("note.md")).toMatchObject({ "sr-interval": 3, reviewed: TODAY });
    });

    test("only the active note is auto-reviewed", async () => {
        const app = new App();
        app.addNote("note.md", { tags: ["#review"] });
        await start(app, { autoMarkReviewedStandard: true });

        app.edit("note.md");
        await settle();

        expect(app.frontmatter("note.md")).toEqual({});
    });

    test("postponing blocks auto-review for the rest of the day", async () => {
        const app = new App();
        const file = app.addNote("note.md", {
            tags: ["#review"],
            frontmatter: scheduled(TODAY),
        });
        const plugin = await start(app, { autoMarkReviewedStandard: true });
        app.workspace.activeFile = file;

        await run(plugin, "srs-note-review-postpone");
        await settle();
        // Random 0 -> 10 + round(-5) = 5 days
        expect(app.frontmatter("note.md")["sr-due"]).toBe("2024-01-15");
        expect(plugin.data.postponedOn).toEqual({ "note.md": TODAY });

        // Editing later the same day leaves the postponement alone
        app.edit("note.md");
        await settle();
        expect(app.frontmatter("note.md")).toEqual(scheduled("2024-01-15"));

        // The next day, an edit counts as a review again
        jest.setSystemTime(new Date(2024, 0, 11, 9, 0, 0));
        app.edit("note.md");
        await settle();
        expect(app.frontmatter("note.md")["reviewed"]).toBe("2024-01-11");
        expect(plugin.data.postponedOn).toEqual({});
    });

    test("resetting the active note doesn't immediately review it again", async () => {
        const app = new App();
        const file = app.addNote("note.md", {
            tags: ["#review"],
            frontmatter: scheduled("2024-01-01"),
        });
        const plugin = await start(app, { autoMarkReviewedStandard: true });
        app.workspace.activeFile = file;

        await run(plugin, "srs-note-review-reset");
        await settle();

        expect(app.frontmatter("note.md")).toEqual({});
        expect(plugin.reviewDecks["#review"].newNotes.map((f) => f.path)).toEqual(["note.md"]);
    });

    test("only today's postponements are kept when the plugin loads", async () => {
        const app = new App();
        const plugin = await start(app, {}, { postponedOn: { a: TODAY, b: "2024-01-09" } });
        expect(plugin.data.postponedOn).toEqual({ a: TODAY });
    });
});

describe("protecting frontmatter", () => {
    test("a damaged due date is repaired by a review, not spread to other fields", async () => {
        const app = new App();
        const file = app.addNote("note.md", {
            tags: ["#review"],
            frontmatter: { "sr-due": null, "sr-interval": 10, "sr-ease": 250 },
        });
        const plugin = await start(app);
        app.workspace.activeFile = file;

        await run(plugin, "srs-note-review-good");
        expect(app.frontmatter("note.md")).toEqual({
            "sr-due": "2024-02-04",
            "sr-interval": 25,
            "sr-ease": 250,
            reviewed: TODAY,
        });
    });

    test("a damaged due date doesn't hide other due notes", async () => {
        const app = new App();
        app.addNote("a.md", { tags: ["#review"], frontmatter: scheduled("2024-03-01") });
        app.addNote("bad.md", { tags: ["#review"], frontmatter: scheduled("???") });
        app.addNote("b.md", { tags: ["#review"], frontmatter: scheduled("2024-01-02") });
        const plugin = await start(app);

        const due = plugin.reviewDecks["#review"].dueNotes().map((sn) => sn.note.path);
        expect(due).toEqual(["bad.md", "b.md"]);
    });

    test("a second command builds on the first even before the note is re-indexed", async () => {
        const app = new App();
        const file = app.addNote("note.md", {
            tags: ["#review"],
            frontmatter: scheduled(TODAY, 10, 0),
        });
        const plugin = await start(app);
        app.workspace.activeFile = file;

        await run(plugin, "srs-note-review-easy"); // 10 -> 12
        await run(plugin, "srs-note-review-double-interval"); // 12 -> 24
        expect(app.frontmatter("note.md")).toMatchObject({
            "sr-interval": 24,
            "sr-due": "2024-02-03",
        });
    });

    test("an invalid sr-type leaves the note alone", async () => {
        const app = new App();
        const file = app.addNote("note.md", {
            tags: ["#review"],
            frontmatter: { "sr-type": "weekly" },
        });
        const plugin = await start(app);
        app.workspace.activeFile = file;

        await run(plugin, "srs-note-review-good");
        expect(app.frontmatter("note.md")).toEqual({ "sr-type": "weekly" });
        expect(Notice.messages).toEqual([
            "sr-type attribute can only be standard, geometric or periodic",
        ]);
    });

    test("a failed write is reported and doesn't change the schedule", async () => {
        const app = new App();
        const file = app.addNote("note.md", {
            tags: ["#review"],
            frontmatter: scheduled(TODAY),
        });
        const plugin = await start(app);
        app.workspace.activeFile = file;
        jest.spyOn(console, "error").mockImplementation(() => undefined);
        jest.spyOn(app.fileManager, "processFrontMatter").mockRejectedValue(new Error("bad YAML"));

        await run(plugin, "srs-note-review-good");
        expect(Notice.messages).toEqual(['Could not update "note": bad YAML']);
        expect(plugin.reviewDecks["#review"].dueCount()).toBe(1);
    });
});

describe("keeping decks in sync with the vault", () => {
    test("adding and removing a review tag updates decks immediately", async () => {
        const app = new App();
        app.addNote("note.md");
        const plugin = await start(app);
        expect(plugin.reviewDecks).toEqual({});

        app.edit("note.md", { tags: ["#review"] });
        await settle();
        expect(plugin.reviewDecks["#review"].newNotes.map((f) => f.path)).toEqual(["note.md"]);

        app.edit("note.md", { tags: [] });
        await settle();
        expect(plugin.reviewDecks).toEqual({});
    });

    test("rename and delete", async () => {
        const app = new App();
        app.addNote("old.md", { tags: ["#review"], frontmatter: scheduled("2024-01-01") });
        app.addNote("keep.md", { tags: ["#review"], frontmatter: scheduled("2024-01-01") });
        const plugin = await start(app);

        app.rename("old.md", "new.md");
        const paths = () =>
            plugin.reviewDecks["#review"].scheduledNotes.map((sn) => sn.note.path).sort();
        expect(paths()).toEqual(["keep.md", "new.md"]);

        app.delete("new.md");
        expect(paths()).toEqual(["keep.md"]);
        expect(statusBar(plugin)).toBe("All: 1 due");
    });

    test("changes made while Obsidian was closed are picked up from the cache", async () => {
        const app = new App();
        app.addNote("note.md", { tags: ["#review"], frontmatter: scheduled("2024-01-01") });
        const first = await start(app);
        first.onunload(); // flushes cache.json
        expect(statusBar(first)).toBe("All: 1 due");

        app.editOffline("note.md", { frontmatter: { "sr-due": "2024-03-01" } });
        app.addNote("added.md", { tags: ["#review"] });

        const second = await start(app);
        const deck = second.reviewDecks["#review"];
        expect(deck.dueCount()).toBe(0);
        expect(deck.newNotes.map((f) => f.path)).toEqual(["added.md"]);
    });

    test("a wrong cache entry is corrected even if the file hasn't changed", async () => {
        const app = new App();
        const file = app.addNote("note.md", {
            tags: ["#review"],
            frontmatter: scheduled("2024-01-01"),
        });
        const blank = { path: "note.md", tags: [], reviewTags: [], scheduling: null };
        await writeCache(app, { "note.md": { ...blank, mtime: file.stat.mtime } });

        const plugin = await start(app);
        expect(plugin.reviewDecks["#review"].dueCount()).toBe(1);
    });

    test("files Obsidian hasn't indexed yet keep their cached entry", async () => {
        const app = new App();
        app.addNote("note.md", { tags: ["#review"], frontmatter: scheduled("2024-01-01") });
        const first = await start(app);
        first.onunload();

        app.addNote("new.md", { tags: ["#review"] });
        app.metadataCache.indexed.clear();
        const second = await start(app);
        const deck = second.reviewDecks["#review"];
        expect(deck.scheduledNotes.map((sn) => sn.note.path)).toEqual(["note.md"]);
        expect(deck.newNotes).toEqual([]);

        app.edit("new.md"); // indexing finishes
        await settle();
        expect(deck.newNotes.map((f) => f.path)).toEqual(["new.md"]);
    });

    test("renaming a note whose metadata isn't available yet keeps it scheduled", async () => {
        const app = new App();
        app.addNote("old.md", { tags: ["#review"], frontmatter: scheduled("2024-01-01") });
        const plugin = await start(app);

        app.metadataCache.indexed.delete("old.md");
        app.rename("old.md", "new.md");

        const paths = plugin.reviewDecks["#review"].scheduledNotes.map((sn) => sn.note.path);
        expect(paths).toEqual(["new.md"]);
    });

    test("the cache file is only written when an entry changed", async () => {
        const app = new App();
        app.addNote("note.md", { tags: ["#review"], frontmatter: scheduled("2024-01-01") });
        app.addNote("other.md", { tags: ["#draft"] });
        const write = jest.spyOn(app.vault.adapter, "write");
        const plugin = await start(app);
        plugin.onunload();
        expect(write).toHaveBeenCalledTimes(1);

        // Neither an edit to the body nor a sync that finds nothing new counts
        app.edit("note.md");
        app.edit("other.md");
        await settle();
        await plugin.sync();
        plugin.onunload();
        expect(write).toHaveBeenCalledTimes(1);

        app.edit("other.md", { tags: ["#final"] });
        await settle();
        plugin.onunload();
        expect(write).toHaveBeenCalledTimes(2);
    });

    test("overlapping syncs don't replace a newer cache with the saved one", async () => {
        const app = new App();
        app.addNote("note.md", { tags: ["#review"], frontmatter: scheduled("2024-01-01") });
        (await start(app)).onunload();

        const plugin = new SRPlugin(app as never, MANIFEST as never);
        plugins.push(plugin);
        await plugin.onload();
        plugin.data.settings.tagsToReview = ["#review"];
        await Promise.all([plugin.sync(), plugin.sync()]);
        expect(plugin.reviewDecks["#review"].scheduledNotes).toHaveLength(1);
    });

    test("Force Rebuild Cache writes a new file straight away", async () => {
        const app = new App();
        app.addNote("note.md", { tags: ["#review"] });
        await writeCache(app, {});
        const plugin = await start(app);

        await run(plugin, "srs-note-review-force-rebuild-cache");
        const saved = JSON.parse(await app.vault.adapter.read(CACHE_PATH)) as ReviewCache;
        expect(Object.keys(saved.notes)).toEqual(["note.md"]);
    });

    test("ignored folders respect path boundaries", async () => {
        const app = new App();
        app.addNote("Archive/x.md", { tags: ["#review"] });
        app.addNote("Archive 2/y.md", { tags: ["#review"] });
        const plugin = await start(app, { noteFoldersToIgnore: ["Archive"] });
        await plugin.sync();

        expect(plugin.reviewDecks["#review"].newNotes.map((f) => f.path)).toEqual([
            "Archive 2/y.md",
        ]);
    });

    test("changing the review tags rebuilds the decks", async () => {
        const app = new App();
        app.addNote("a.md", { tags: ["#review"] });
        app.addNote("b.md", { tags: ["#other"] });
        const plugin = await start(app);
        expect(Object.keys(plugin.reviewDecks)).toEqual(["#review"]);

        plugin.data.settings.tagsToReview = ["#other"];
        await plugin.sync();
        expect(Object.keys(plugin.reviewDecks)).toEqual(["#other"]);
    });
});

describe("reschedule backlog", () => {
    test("each past-due note is rescheduled once, spread over the window", async () => {
        const app = new App();
        app.addNote("shared.md", {
            tags: ["#review", "#other"],
            frontmatter: scheduled("2024-01-01"),
        });
        app.addNote("a.md", { tags: ["#review"], frontmatter: scheduled("2024-01-02") });
        app.addNote("b.md", { tags: ["#other"], frontmatter: scheduled("2024-01-03") });
        app.addNote("today.md", { tags: ["#review"], frontmatter: scheduled(TODAY) });
        const plugin = await start(app, { tagsToReview: ["#review", "#other"] });
        await plugin.sync();

        const writes = jest.spyOn(app.fileManager, "processFrontMatter");
        await internals(plugin).rescheduleBacklog({
            deck: "all",
            noteType: NoteTypes.ALL,
            days: 2,
            includeWeekends: true,
            minInterval: null,
            maxInterval: null,
        });

        expect(writes).toHaveBeenCalledTimes(3);
        for (const path of ["shared.md", "a.md", "b.md"]) {
            expect(["2024-01-11", "2024-01-12"]).toContain(app.frontmatter(path)["sr-due"]);
        }
        expect(app.frontmatter("today.md")["sr-due"]).toBe(TODAY);
        expect(statusBar(plugin)).toBe("All: 1 due");
    });

    const everything: RescheduleOptions = {
        deck: "all",
        noteType: NoteTypes.ALL,
        days: 1,
        includeWeekends: true,
        minInterval: null,
        maxInterval: null,
    };

    test("one note that can't be updated doesn't stop the rest", async () => {
        const app = new App();
        for (const name of ["a", "b", "c"]) {
            app.addNote(`${name}.md`, {
                tags: ["#review"],
                frontmatter: scheduled("2024-01-01"),
            });
        }
        const plugin = await start(app);
        jest.spyOn(console, "error").mockImplementation(() => undefined);
        const original = app.fileManager.processFrontMatter;
        jest.spyOn(app.fileManager, "processFrontMatter").mockImplementation((file, fn) =>
            file.path === "b.md" ? Promise.reject(new Error("bad YAML")) : original(file, fn),
        );

        await internals(plugin).rescheduleBacklog(everything);
        expect(app.frontmatter("a.md")["sr-due"]).toBe("2024-01-11");
        expect(app.frontmatter("b.md")["sr-due"]).toBe("2024-01-01");
        expect(app.frontmatter("c.md")["sr-due"]).toBe("2024-01-11");
        expect(Notice.messages).toContain("Rescheduled 2 notes; could not update 1: b");
        expect(statusBar(plugin)).toBe("All: 1 due");
    });

    test("a note reviewed during the run keeps its new date", async () => {
        const app = new App();
        app.addNote("a.md", { tags: ["#review"], frontmatter: scheduled("2024-01-01") });
        const b = app.addNote("b.md", { tags: ["#review"], frontmatter: scheduled("2024-01-02") });
        const plugin = await start(app);

        const running = internals(plugin).rescheduleBacklog(everything);
        await plugin.saveReviewResponse(b as never, ReviewResponse.Postpone); // 5 days, unjittered
        await running;

        expect(app.frontmatter("a.md")["sr-due"]).toBe("2024-01-11");
        expect(app.frontmatter("b.md")["sr-due"]).toBe("2024-01-15");
        expect(Notice.messages).toContain(
            "Rescheduled 1 notes; skipped 1 that changed in the meantime",
        );
    });
});

describe("lifecycle", () => {
    test("nothing runs after the plugin is unloaded", async () => {
        const app = new App();
        app.addNote("note.md", { tags: ["#review"] });
        const write = jest.spyOn(app.vault.adapter, "write");
        const plugin = new SRPlugin(app as never, MANIFEST as never);
        plugins.push(plugin);
        await plugin.onload();

        const syncing = plugin.sync(); // waiting for cache.json
        plugin.onunload();
        await syncing;
        plugin.onunload();
        expect(plugin.reviewDecks).toEqual({});
        expect(write).not.toHaveBeenCalled();

        const sync = jest.spyOn(plugin, "sync");
        const setTimeoutSpy = jest.spyOn(window, "setTimeout");
        for (const ready of app.workspace.layoutReadyCallbacks) ready();
        expect(setTimeoutSpy).not.toHaveBeenCalled();
        expect(sync).not.toHaveBeenCalled();
    });

    test("due counts roll over at midnight", async () => {
        const app = new App();
        app.addNote("note.md", { tags: ["#review"], frontmatter: scheduled("2024-01-11") });
        const everyMinute: (() => void)[] = [];
        jest.spyOn(window, "setInterval").mockImplementation(((callback: () => void) => {
            everyMinute.push(callback);
            return 0;
        }) as never);
        const plugin = await start(app);
        expect(statusBar(plugin)).toBe("All: 0 due");

        jest.setSystemTime(new Date(2024, 0, 11, 0, 0, 30));
        for (const callback of everyMinute) callback();
        expect(statusBar(plugin)).toBe("All: 1 due");
    });
});
