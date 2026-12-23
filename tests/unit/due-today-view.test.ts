import moment from "moment";
import * as obsidian from "obsidian";

import { DueTodayView } from "src/due-today-view";
import type SRPlugin from "src/main";
import { NoteTypes, ReviewDeck, SchedNote } from "src/review-deck";
import type * as FakeObsidian from "./__mocks__/obsidian";

const { App, TFile, installDomHelpers } = obsidian as unknown as typeof FakeObsidian;

const NOW = new Date(2024, 0, 10, 12, 0, 0);
const TODAY = new Date(2024, 0, 10).getTime();
const DAY = 24 * 3600 * 1000;

const file = (name: string) => new TFile(`${name}.md`) as unknown as obsidian.TFile;
const sched = (name: string, dueUnix: number): SchedNote => ({
    note: file(name),
    dueUnix,
    ease: 250,
    noteType: NoteTypes.STANDARD,
    interval: 1,
    rebalance: true,
});

function setup(dueTodayShowNewNotes = false) {
    const app = new App();
    const deck = new ReviewDeck("#review");
    deck.scheduledNotes = [
        sched("overdue", TODAY - DAY),
        sched("today", TODAY),
        sched("tomorrow", TODAY + DAY),
    ];
    deck.newNotes = [file("new")];

    const openFromDeck = jest.fn(() => Promise.resolve());
    const plugin = {
        reviewDecks: { "#review": deck } as Record<string, ReviewDeck>,
        data: { settings: { dueTodayShowNewNotes } },
        openFromDeck,
    };
    const view = new DueTodayView({ app } as never, plugin as unknown as SRPlugin);
    const content = view.containerEl.children[1];
    const titles = (selector: string) =>
        [...content.querySelectorAll(selector)].map((el) => el.textContent);
    return {
        app,
        plugin,
        deck,
        view,
        content,
        files: () => titles(".nav-file"),
        folders: () => titles(".nav-folder-title-content"),
        click: (selector: string, index = 0) =>
            content.querySelectorAll<HTMLElement>(selector)[index].click(),
    };
}

beforeAll(() => {
    (window as unknown as { moment: typeof moment }).moment = moment;
    installDomHelpers();
});

beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
});

afterEach(() => {
    jest.useRealTimers();
});

test("a collapsed deck shows its count, but creates no rows until it's expanded", async () => {
    const { view, files, folders, click } = setup();
    await view.onOpen();
    expect(folders()).toEqual(["#review (2)"]);
    expect(files()).toEqual([]);

    click(".nav-folder-title");
    expect(files()).toEqual(["overdue", "today"]);

    click(".nav-folder-title");
    expect(files()).toEqual([]);
});

test("expanded folders stay expanded across redraws", async () => {
    const { view, files, click } = setup();
    await view.onOpen();
    click(".nav-folder-title");
    await view.onOpen();
    expect(files()).toEqual(["overdue", "today"]);
});

test("the open note is revealed and highlighted straight away", async () => {
    const { app, deck, view, content, files } = setup();
    app.workspace.activeFile = deck.scheduledNotes[1].note as never;
    await view.onOpen();
    expect(files()).toEqual(["overdue", "today"]);
    expect(content.querySelector(".is-active")?.textContent).toBe("today");
});

test("new notes get their own folder when enabled", async () => {
    const { app, deck, view, files, folders, click } = setup(true);
    await view.onOpen();
    click(".nav-folder-title");
    expect(folders()).toEqual(["#review (2)", "New"]);
    expect(files()).toEqual(["overdue", "today"]);

    app.workspace.activeFile = deck.newNotes[0] as never;
    await view.onOpen();
    expect(files()).toEqual(["new", "overdue", "today"]);
});

test("clicking a note opens it from its deck", async () => {
    const { plugin, deck, view, click } = setup();
    await view.onOpen();
    click(".nav-folder-title");
    click(".nav-file-title", 1);
    expect(plugin.openFromDeck).toHaveBeenCalledWith("#review", deck.scheduledNotes[1].note);
});

test("says so when nothing is due", async () => {
    const { deck, view, files } = setup();
    deck.scheduledNotes = [];
    await view.onOpen();
    expect(files()).toEqual(["Nothing due today"]);
});

test("bursts of changes cause one redraw, and none after closing", async () => {
    const { plugin, view, folders } = setup();
    await view.onOpen();
    plugin.reviewDecks = {};
    view.requestRedraw();
    view.requestRedraw();
    expect(jest.getTimerCount()).toBe(1);
    jest.runAllTimers();
    expect(folders()).toEqual([]);

    view.requestRedraw();
    await view.onClose();
    expect(jest.getTimerCount()).toBe(0);
});
