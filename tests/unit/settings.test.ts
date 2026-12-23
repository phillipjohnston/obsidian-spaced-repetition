import * as obsidian from "obsidian";

import type SRPlugin from "src/main";
import { DEFAULT_SETTINGS, SRSettingTab, SRSettings } from "src/settings";
import type * as FakeObsidian from "./__mocks__/obsidian";

const { Notice, Setting, installDomHelpers } = obsidian as unknown as typeof FakeObsidian;

function setup(overrides: Partial<SRSettings> = {}) {
    const settings: SRSettings = { ...DEFAULT_SETTINGS, ...overrides };
    const plugin = {
        data: { settings },
        savePluginData: jest.fn(() => Promise.resolve()),
        sync: jest.fn(() => Promise.resolve()),
    };
    const tab = new SRSettingTab({} as never, plugin as unknown as SRPlugin);
    Setting.all = [];
    tab.display();
    // The latest one, since resetting a value redraws the tab
    const control = (name: string, index = 0) => {
        const setting = Setting.all.filter((s) => s.name === name).at(-1);
        if (!setting) throw new Error(`No such setting: ${name}`);
        return setting.controls[index];
    };
    return { settings, plugin, control };
}

beforeAll(() => installDomHelpers());

beforeEach(() => {
    jest.useFakeTimers();
    Notice.messages = [];
});

afterEach(() => {
    jest.useRealTimers();
});

test("editing a second field doesn't discard the change to the first", async () => {
    const { settings, plugin, control } = setup();
    await control("Base ease").change("200");
    await control("Tags to review").change("#a b");
    await jest.runAllTimersAsync();

    expect(settings.baseEase).toBe(200);
    expect(settings.tagsToReview).toEqual(["#a", "#b"]);
    expect(plugin.savePluginData).toHaveBeenCalledTimes(2);
    expect(plugin.sync).toHaveBeenCalledTimes(1);
});

test("only the last of several quick edits is applied", async () => {
    const { settings, plugin, control } = setup();
    for (const text of ["#r", "#re", "#rev"]) await control("Tags to review").change(text);
    await jest.runAllTimersAsync();
    expect(settings.tagsToReview).toEqual(["#rev"]);
    expect(plugin.sync).toHaveBeenCalledTimes(1);
});

test("invalid numbers are refused", async () => {
    const { settings, plugin, control } = setup();
    await control("Base ease").change("12");
    await control("Geometric note factor").change("1.01");
    await control("Maximum interval in days").change("lots");
    await jest.runAllTimersAsync();

    expect(settings).toEqual(DEFAULT_SETTINGS);
    expect(plugin.savePluginData).not.toHaveBeenCalled();
    expect(control("Base ease").value).toBe("250");
    expect(Notice.messages).toEqual([
        "The base ease must be at least 130.",
        "The factor must be at least 1.01.",
        "Please provide a valid number.",
    ]);
});

test("the easy bonus is edited as a percentage", async () => {
    const { settings, control } = setup({ easyBonus: 1.1 }); // 1.1 * 100 isn't exactly 110
    expect(control("Easy Bonus").value).toBe("110");
    await control("Easy Bonus").change("145");
    await jest.runAllTimersAsync();
    expect(settings.easyBonus).toBe(1.45);
});

test("resetting a value wins over an edit that is still pending", async () => {
    const { settings, control } = setup({ baseEase: 300 });
    await control("Base ease").change("280");
    await control("Base ease", 1).click();
    await jest.runAllTimersAsync();
    expect(settings.baseEase).toBe(DEFAULT_SETTINGS.baseEase);
    expect(control("Base ease").value).toBe("250");
});
