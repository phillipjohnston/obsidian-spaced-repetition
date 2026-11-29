import { App, Modal, Setting } from "obsidian";

import { NoteTypes } from "src/review-deck";
import type { RescheduleOptions } from "src/reschedule";

export class RescheduleBacklogModal extends Modal {
    private options: RescheduleOptions = {
        deck: "all",
        noteType: NoteTypes.ALL,
        days: 7,
        includeWeekends: true,
        minInterval: null,
        maxInterval: null,
    };

    constructor(
        app: App,
        private deckKeys: string[],
        private onSubmit: (options: RescheduleOptions) => Promise<void>,
    ) {
        super(app);
    }

    onOpen() {
        const { contentEl } = this;
        const parseOptionalInt = (value: string): number | null => {
            const n = parseInt(value);
            return isNaN(n) ? null : n;
        };

        contentEl.createEl("h1", { text: "Backlog Rescheduling" });

        new Setting(contentEl)
            .setName("Deck")
            .setDesc("Select which deck(s) to reschedule.")
            .addDropdown((dropDown) => {
                dropDown.addOption("all", "All");
                for (const deck of this.deckKeys) {
                    dropDown.addOption(deck, deck);
                }
                dropDown.onChange((value) => {
                    this.options.deck = value;
                });
            });

        new Setting(contentEl)
            .setName("Note Type")
            .setDesc("Select the note types to reschedule.")
            .addDropdown((dropDown) => {
                dropDown.addOption(String(NoteTypes.ALL), "All");
                dropDown.addOption(String(NoteTypes.STANDARD), "Standard");
                dropDown.addOption(String(NoteTypes.PERIODIC), "Periodic");
                dropDown.addOption(String(NoteTypes.GEOMETRIC), "Geometric");
                dropDown.onChange((value) => {
                    this.options.noteType = parseInt(value) as NoteTypes;
                });
            });

        new Setting(contentEl).setName("Days to spread over").addText((text) =>
            text.setValue("7").onChange((value) => {
                const n = parseInt(value);
                this.options.days = n > 0 ? n : 7;
            }),
        );

        new Setting(contentEl)
            .setName("Include weekends?")
            .setDesc("Determine whether notes will be rescheduled for weekends.")
            .addDropdown((dropDown) => {
                dropDown.addOption("true", "Yes");
                dropDown.addOption("false", "No");
                dropDown.onChange((value) => {
                    this.options.includeWeekends = value === "true";
                });
            });

        new Setting(contentEl)
            .setName("Minimum interval (days)")
            .setDesc(
                "Only reschedule notes with interval >= this value. Leave empty for no minimum.",
            )
            .addText((text) =>
                text.setPlaceholder("No minimum").onChange((value) => {
                    this.options.minInterval = parseOptionalInt(value);
                }),
            );

        new Setting(contentEl)
            .setName("Maximum interval (days)")
            .setDesc(
                "Only reschedule notes with interval <= this value. Leave empty for no maximum.",
            )
            .addText((text) =>
                text.setPlaceholder("No maximum").onChange((value) => {
                    this.options.maxInterval = parseOptionalInt(value);
                }),
            );

        new Setting(contentEl).addButton((btn) =>
            btn
                .setButtonText("Reschedule")
                .setCta()
                .onClick(() => {
                    this.close();
                    void this.onSubmit({ ...this.options });
                }),
        );
    }

    onClose() {
        this.contentEl.empty();
    }
}
