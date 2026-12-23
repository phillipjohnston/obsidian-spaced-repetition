import { Notice, PluginSettingTab, Setting, App } from "obsidian";
import type SRPlugin from "src/main";
import { t } from "src/lang/helpers";
import { setLogDebugMode } from "src/logger";
import { parseTagList } from "src/note-utils";

export type NoteTypeDefault = "standard" | "geometric" | "periodic";

export interface SRSettings {
    // notes
    tagsToReview: string[];
    noteFoldersToIgnore: string[];
    openRandomNote: boolean;
    autoNextNote: boolean;
    scheduleWeekends: boolean;
    disableFileMenuReviewOptions: boolean;
    maxNDaysNotesReviewQueue: number;
    defaultNoteType: NoteTypeDefault;
    // filtering
    highIntervalThreshold: number;
    mostOverdueThreshold: number;
    // UI preferences
    initiallyExpandAllSubdecksInTree: boolean;
    dueTodayShowNewNotes: boolean;
    // auto-mark reviewed
    autoMarkReviewedStandard: boolean;
    autoMarkReviewedPeriodic: boolean;
    autoMarkReviewedGeometric: boolean;
    autoMarkReviewedThresholdDays: number;
    autoMarkReviewedDueDateThresholdDays: number;
    // algorithm
    baseEase: number;
    lapsesIntervalChange: number;
    easyBonus: number;
    maximumInterval: number;
    geometricNoteFactor: number;
    geometricNoteFirstReviewInterval: number;
    periodicNoteDefaultInterval: number;
    // logging
    showDebugMessages: boolean;
}

export const DEFAULT_SETTINGS: SRSettings = {
    // notes
    tagsToReview: ["#review"],
    noteFoldersToIgnore: [],
    openRandomNote: false,
    autoNextNote: false,
    scheduleWeekends: false,
    disableFileMenuReviewOptions: false,
    maxNDaysNotesReviewQueue: 365,
    defaultNoteType: "standard",
    // filtering
    highIntervalThreshold: 180,
    mostOverdueThreshold: 180,
    // UI settings
    initiallyExpandAllSubdecksInTree: false,
    dueTodayShowNewNotes: false,
    // auto-mark reviewed
    autoMarkReviewedStandard: false,
    autoMarkReviewedPeriodic: false,
    autoMarkReviewedGeometric: false,
    autoMarkReviewedThresholdDays: 30,
    autoMarkReviewedDueDateThresholdDays: 30,
    // algorithm
    baseEase: 250,
    lapsesIntervalChange: 0.5,
    easyBonus: 1.3,
    maximumInterval: 36525,
    geometricNoteFactor: 2.91,
    geometricNoteFirstReviewInterval: 30,
    periodicNoteDefaultInterval: 30,
    // logging
    showDebugMessages: false,
};

type KeysOfType<T> = {
    [K in keyof SRSettings]: SRSettings[K] extends T ? K : never;
}[keyof SRSettings];
type ToggleKey = KeysOfType<boolean>;
type NumberKey = KeysOfType<number>;

/** Wait this long after the last keystroke before applying a text setting. */
const APPLY_DELAY_MS = 512;

interface NumberSettingOptions {
    key: NumberKey;
    name: string;
    desc?: string;
    /** Shown when the value is rejected by `isValid`. */
    warning: string;
    isValid?: (value: number) => boolean;
    parse?: (text: string) => number;
    format?: (value: number) => string;
}

export class SRSettingTab extends PluginSettingTab {
    private plugin: SRPlugin;

    constructor(app: App, plugin: SRPlugin) {
        super(app, plugin);
        this.plugin = plugin;
    }

    private async update(changes: Partial<SRSettings>): Promise<void> {
        Object.assign(this.plugin.data.settings, changes);
        await this.plugin.savePluginData();
    }

    /** A debouncer for one control, so that editing another doesn't cancel it. */
    private debouncer(): { run(callback: () => Promise<void>): void; cancel(): void } {
        let timer = 0;
        return {
            run: (callback) => {
                window.clearTimeout(timer);
                timer = window.setTimeout(() => void callback(), APPLY_DELAY_MS);
            },
            cancel: () => window.clearTimeout(timer),
        };
    }

    private addToggle(name: string, desc: string | null, key: ToggleKey): void {
        const setting = new Setting(this.containerEl).setName(name);
        if (desc !== null) setting.setDesc(desc);
        setting.addToggle((toggle) =>
            toggle
                .setValue(this.plugin.data.settings[key])
                .onChange((value) => this.update({ [key]: value })),
        );
    }

    /** A text area whose changes require the decks to be rebuilt. */
    private addListSetting(
        name: string,
        desc: string,
        value: string,
        apply: (text: string) => Partial<SRSettings>,
    ): void {
        const debouncer = this.debouncer();
        new Setting(this.containerEl)
            .setName(name)
            .setDesc(desc)
            .addTextArea((area) =>
                area.setValue(value).onChange((text) =>
                    debouncer.run(async () => {
                        await this.update(apply(text));
                        await this.plugin.sync();
                    }),
                ),
            );
    }

    private addResetButton(setting: Setting, key: NumberKey, beforeReset?: () => void): void {
        setting.addExtraButton((button) =>
            button
                .setIcon("reset")
                .setTooltip(t("RESET_DEFAULT"))
                .onClick(async () => {
                    beforeReset?.();
                    await this.update({ [key]: DEFAULT_SETTINGS[key] });
                    this.display();
                }),
        );
    }

    private addNumberSetting(options: NumberSettingOptions): void {
        const {
            key,
            isValid = (value) => value >= 1,
            parse = (text) => Number.parseInt(text),
            format = String,
        } = options;
        const debouncer = this.debouncer();

        const setting = new Setting(this.containerEl).setName(options.name);
        if (options.desc) setting.setDesc(options.desc);
        setting.addText((text) =>
            text.setValue(format(this.plugin.data.settings[key])).onChange((input) =>
                debouncer.run(async () => {
                    const value = parse(input);
                    if (Number.isNaN(value)) {
                        new Notice(t("VALID_NUMBER_WARNING"));
                    } else if (!isValid(value)) {
                        new Notice(options.warning);
                        text.setValue(format(this.plugin.data.settings[key]));
                    } else {
                        await this.update({ [key]: value });
                    }
                }),
            ),
        );
        this.addResetButton(setting, key, () => debouncer.cancel());
    }

    display(): void {
        const { containerEl } = this;
        const settings = this.plugin.data.settings;

        containerEl.empty();

        const header = containerEl.createEl("h1", { text: t("SETTINGS_HEADER") });
        header.addClass("sr-centered");

        containerEl.createDiv().innerHTML = t("CHECK_WIKI", {
            wiki_url: "https://www.stephenmwangi.com/obsidian-spaced-repetition/",
        });

        this.addListSetting(
            t("FOLDERS_TO_IGNORE"),
            t("FOLDERS_TO_IGNORE_DESC"),
            settings.noteFoldersToIgnore.join("\n"),
            (text) => ({
                noteFoldersToIgnore: text
                    .split(/\n+/)
                    .map((v) => v.trim())
                    .filter((v) => v),
            }),
        );

        containerEl.createEl("h3", { text: t("NOTES") });

        this.addListSetting(
            t("TAGS_TO_REVIEW"),
            t("TAGS_TO_REVIEW_DESC"),
            settings.tagsToReview.join(" "),
            (text) => ({ tagsToReview: parseTagList(text) }),
        );

        this.addToggle(t("OPEN_RANDOM_NOTE"), t("OPEN_RANDOM_NOTE_DESC"), "openRandomNote");
        this.addToggle("Schedule During Weekend", null, "scheduleWeekends");
        this.addToggle(t("AUTO_NEXT_NOTE"), null, "autoNextNote");
        this.addToggle(
            t("DISABLE_FILE_MENU_REVIEW_OPTIONS"),
            t("DISABLE_FILE_MENU_REVIEW_OPTIONS_DESC"),
            "disableFileMenuReviewOptions",
        );

        this.addNumberSetting({
            key: "maxNDaysNotesReviewQueue",
            name: t("MAX_N_DAYS_REVIEW_QUEUE"),
            warning: t("MIN_ONE_DAY"),
        });

        new Setting(containerEl)
            .setName(t("DEFAULT_NOTE_TYPE"))
            .setDesc(t("DEFAULT_NOTE_TYPE_DESC"))
            .addDropdown((dropdown) =>
                dropdown
                    .addOption("standard", t("DEFAULT_NOTE_TYPE_STANDARD"))
                    .addOption("geometric", t("DEFAULT_NOTE_TYPE_GEOMETRIC"))
                    .addOption("periodic", t("DEFAULT_NOTE_TYPE_PERIODIC"))
                    .setValue(settings.defaultNoteType)
                    .onChange((value) =>
                        this.update({ defaultNoteType: value as NoteTypeDefault }),
                    ),
            );

        this.addNumberSetting({
            key: "highIntervalThreshold",
            name: "High interval threshold",
            desc: "Minimum interval (in days) for notes to appear in 'Review High-Interval Notes' command.",
            warning: "Value must be at least 1",
        });
        this.addNumberSetting({
            key: "mostOverdueThreshold",
            name: "Most overdue threshold",
            desc: "Minimum days overdue for notes to appear in 'Review Most Overdue Notes' command.",
            warning: "Value must be at least 1",
        });

        containerEl.createEl("h3", { text: t("UI_PREFERENCES") });

        this.addToggle(
            t("INITIALLY_EXPAND_SUBDECKS_IN_TREE"),
            t("INITIALLY_EXPAND_SUBDECKS_IN_TREE_DESC"),
            "initiallyExpandAllSubdecksInTree",
        );
        this.addToggle(
            t("DUE_TODAY_SHOW_NEW_NOTES"),
            t("DUE_TODAY_SHOW_NEW_NOTES_DESC"),
            "dueTodayShowNewNotes",
        );

        containerEl.createEl("h3", { text: t("AUTO_MARK_REVIEWED_HEADER") });

        this.addToggle(
            t("AUTO_MARK_REVIEWED_STANDARD"),
            t("AUTO_MARK_REVIEWED_STANDARD_DESC"),
            "autoMarkReviewedStandard",
        );
        this.addToggle(
            t("AUTO_MARK_REVIEWED_PERIODIC"),
            t("AUTO_MARK_REVIEWED_PERIODIC_DESC"),
            "autoMarkReviewedPeriodic",
        );
        this.addToggle(
            t("AUTO_MARK_REVIEWED_GEOMETRIC"),
            t("AUTO_MARK_REVIEWED_GEOMETRIC_DESC"),
            "autoMarkReviewedGeometric",
        );
        this.addNumberSetting({
            key: "autoMarkReviewedThresholdDays",
            name: t("AUTO_MARK_REVIEWED_THRESHOLD"),
            desc: t("AUTO_MARK_REVIEWED_THRESHOLD_DESC"),
            warning: t("AUTO_MARK_REVIEWED_THRESHOLD_MIN_WARNING"),
        });
        this.addNumberSetting({
            key: "autoMarkReviewedDueDateThresholdDays",
            name: t("AUTO_MARK_REVIEWED_DUE_DATE_THRESHOLD"),
            desc: t("AUTO_MARK_REVIEWED_DUE_DATE_THRESHOLD_DESC"),
            warning: t("AUTO_MARK_REVIEWED_THRESHOLD_MIN_WARNING"),
        });

        containerEl.createEl("h3", { text: t("ALGORITHM") });
        containerEl.createDiv().innerHTML = t("CHECK_ALGORITHM_WIKI", {
            algo_url: "https://www.stephenmwangi.com/obsidian-spaced-repetition/algorithms/",
        });

        this.addNumberSetting({
            key: "baseEase",
            name: t("BASE_EASE"),
            desc: t("BASE_EASE_DESC"),
            warning: t("BASE_EASE_MIN_WARNING"),
            isValid: (value) => value >= 130,
        });

        const lapses = new Setting(containerEl)
            .setName(t("LAPSE_INTERVAL_CHANGE"))
            .setDesc(t("LAPSE_INTERVAL_CHANGE_DESC"))
            .addSlider((slider) =>
                slider
                    .setLimits(1, 99, 1)
                    .setValue(settings.lapsesIntervalChange * 100)
                    .setDynamicTooltip()
                    .onChange((value) => this.update({ lapsesIntervalChange: value / 100 })),
            );
        this.addResetButton(lapses, "lapsesIntervalChange");

        this.addNumberSetting({
            key: "easyBonus",
            name: t("EASY_BONUS"),
            desc: t("EASY_BONUS_DESC"),
            warning: t("EASY_BONUS_MIN_WARNING"),
            // Stored as a factor, shown as a percentage
            parse: (text) => Number.parseInt(text) / 100,
            format: (value) => String(Math.round(value * 100)),
        });
        this.addNumberSetting({
            key: "maximumInterval",
            name: t("MAX_INTERVAL"),
            desc: t("MAX_INTERVAL_DESC"),
            warning: t("MAX_INTERVAL_MIN_WARNING"),
        });
        this.addNumberSetting({
            key: "geometricNoteFactor",
            name: t("GEOMETRIC_NOTE_FACTOR"),
            desc: t("GEOMETRIC_NOTE_FACTOR_DESC"),
            warning: t("GEOMETRIC_NOTE_FACTOR_MIN_WARNING"),
            isValid: (value) => value > 1.01,
            parse: Number.parseFloat,
        });
        this.addNumberSetting({
            key: "geometricNoteFirstReviewInterval",
            name: t("GEOMETRIC_NOTE_FIRST_REVIEW_INTERVAL"),
            desc: t("GEOMETRIC_NOTE_FIRST_REVIEW_INTERVAL_DESC"),
            warning: t("GEOMETRIC_NOTE_FIRST_REVIEW_INTERVAL_MIN_WARNING"),
        });
        this.addNumberSetting({
            key: "periodicNoteDefaultInterval",
            name: t("PERIODIC_NOTE_DEFAULT_INTERVAL"),
            desc: t("PERIODIC_NOTE_DEFAULT_INTERVAL_DESC"),
            warning: t("PERIODIC_NOTE_DEFAULT_INTERVAL_MIN_WARNING"),
        });

        containerEl.createEl("h3", { text: t("LOGGING") });
        new Setting(containerEl).setName(t("DISPLAY_DEBUG_INFO")).addToggle((toggle) =>
            toggle.setValue(settings.showDebugMessages).onChange(async (value) => {
                setLogDebugMode(value);
                await this.update({ showDebugMessages: value });
            }),
        );
    }
}
