import { ItemView, WorkspaceLeaf, Menu, TFile } from "obsidian";

import type SRPlugin from "src/main";
import { COLLAPSE_ICON } from "src/constants";
import { ReviewDeck } from "src/review-deck";
import { t } from "src/lang/helpers";

export const DUE_TODAY_VIEW_TYPE = "due-today-view";

const REDRAW_DELAY_MS = 50;

export class DueTodayView extends ItemView {
    private plugin: SRPlugin;
    private redrawTimer = 0;

    constructor(leaf: WorkspaceLeaf, plugin: SRPlugin) {
        super(leaf);
        this.plugin = plugin;
        this.registerEvent(this.app.workspace.on("file-open", () => this.requestRedraw()));
    }

    public onOpen(): Promise<void> {
        this.redraw();
        return Promise.resolve();
    }

    public onClose(): Promise<void> {
        window.clearTimeout(this.redrawTimer);
        this.redrawTimer = 0;
        return Promise.resolve();
    }

    public getViewType(): string {
        return DUE_TODAY_VIEW_TYPE;
    }

    public getDisplayText(): string {
        return t("DUE_TODAY_VIEW_TITLE");
    }

    public getIcon(): string {
        return "SpacedRepIcon";
    }

    /** Redraw shortly, combining bursts of changes (e.g. a folder rename) into one. */
    public requestRedraw(): void {
        if (this.redrawTimer) return;
        this.redrawTimer = window.setTimeout(() => {
            this.redrawTimer = 0;
            this.redraw();
        }, REDRAW_DELAY_MS);
    }

    private redraw(): void {
        const activePath = this.app.workspace.getActiveFile()?.path;
        const endOfToday = window.moment().endOf("day").valueOf();
        const showNewNotes = this.plugin.data.settings.dueTodayShowNewNotes;
        const decks = Object.entries(this.plugin.reviewDecks);

        const rootEl: HTMLElement = createDiv("nav-folder mod-root");
        const childrenEl: HTMLElement = rootEl.createDiv("nav-folder-children");

        let totalDue = 0;
        for (const [deckKey, deck] of decks) {
            const dueNotes = deck.dueNotes(endOfToday).map((sn) => sn.note);
            const newNotes = showNewNotes ? deck.newNotes : [];
            if (dueNotes.length === 0 && newNotes.length === 0) continue;
            totalDue += dueNotes.length;

            // Reveal the open note
            const deckFolderKey = deckKey + ":due-today";
            const newFolderKey = deckKey + ":due-today:new";
            const isActive = (file: TFile) => file.path === activePath;
            if (newNotes.some(isActive)) {
                deck.activeFolders.add(deckFolderKey).add(newFolderKey);
            } else if (dueNotes.some(isActive)) {
                deck.activeFolders.add(deckFolderKey);
            }

            const addFiles = (parentEl: HTMLElement, files: TFile[]) => {
                for (const file of files) this.createFile(parentEl, file, isActive(file), deck);
            };
            const title = `${deckKey} (${dueNotes.length})`;
            this.createFolder(childrenEl, title, deck, deckFolderKey, (deckChildrenEl) => {
                if (newNotes.length > 0) {
                    const newTitle = t("DUE_TODAY_NEW");
                    this.createFolder(deckChildrenEl, newTitle, deck, newFolderKey, (el) =>
                        addFiles(el, newNotes),
                    );
                }
                addFiles(deckChildrenEl, dueNotes);
            });
        }

        if (totalDue === 0 && decks.length > 0) {
            const emptyEl = childrenEl.createDiv("nav-file");
            emptyEl.createDiv("nav-file-title").setText(t("DUE_TODAY_EMPTY"));
        }

        const contentEl: Element = this.containerEl.children[1];
        contentEl.empty();
        contentEl.appendChild(rootEl);
    }

    /**
     * Add a collapsible folder. Its contents are only created while it's expanded:
     * a deck can have thousands of due notes, and the pane is redrawn often.
     */
    private createFolder(
        parentEl: HTMLElement,
        folderTitle: string,
        deck: ReviewDeck,
        folderKey: string,
        renderChildren: (childrenEl: HTMLElement) => void,
    ): void {
        const folderEl = parentEl.createDiv("nav-folder");
        const folderTitleEl = folderEl.createDiv("nav-folder-title");
        const childrenEl = folderEl.createDiv("nav-folder-children");
        const collapseIconEl = folderTitleEl.createDiv(
            "nav-folder-collapse-indicator collapse-icon",
        );
        collapseIconEl.innerHTML = COLLAPSE_ICON;
        folderTitleEl.createDiv("nav-folder-title-content").setText(folderTitle);

        const render = () => {
            const expanded = deck.activeFolders.has(folderKey);
            const iconEl = collapseIconEl.childNodes[0] as HTMLElement;
            iconEl.style.transform = expanded ? "" : "rotate(-90deg)";
            childrenEl.empty();
            if (expanded) renderChildren(childrenEl);
        };
        render();

        folderTitleEl.onClickEvent(() => {
            if (!deck.activeFolders.delete(folderKey)) deck.activeFolders.add(folderKey);
            render();
        });
    }

    private createFile(
        parentEl: HTMLElement,
        file: TFile,
        isActive: boolean,
        deck: ReviewDeck,
    ): void {
        const navFileTitle = parentEl.createDiv("nav-file").createDiv("nav-file-title");
        if (isActive) {
            navFileTitle.addClass("is-active");
        }

        navFileTitle.createDiv("nav-file-title-content").setText(file.basename);

        navFileTitle.addEventListener("click", (event: MouseEvent) => {
            event.preventDefault();
            void this.plugin.openFromDeck(deck.deckName, file);
        });

        navFileTitle.addEventListener("contextmenu", (event: MouseEvent) => {
            event.preventDefault();
            const fileMenu: Menu = new Menu();
            this.app.workspace.trigger("file-menu", fileMenu, file, "my-context-menu", null);
            fileMenu.showAtPosition({ x: event.pageX, y: event.pageY });
        });
    }
}
