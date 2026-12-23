// In-memory fake of the parts of the Obsidian API the plugin uses.
//
// Like the real app, metadata is (re)indexed asynchronously after a write: the
// metadata cache keeps serving the old snapshot until `INDEX_DELAY_MS` later,
// when it updates and fires "changed".

import moment from "moment";

export { moment };

export const INDEX_DELAY_MS = 5;

type Handler = (...args: any[]) => unknown;

class Events {
    private handlers = new Map<string, Handler[]>();

    on(name: string, callback: Handler): { name: string; callback: Handler } {
        const list = this.handlers.get(name) ?? [];
        list.push(callback);
        this.handlers.set(name, list);
        return { name, callback };
    }

    trigger(name: string, ...args: unknown[]): void {
        for (const handler of this.handlers.get(name) ?? []) handler(...args);
    }
}

export class TAbstractFile {
    path: string;
    name: string;
    parent: TFolder | null = null;

    constructor(path: string) {
        this.path = path;
        this.name = path.split("/").pop() ?? path;
    }
}

export class TFile extends TAbstractFile {
    basename: string;
    extension: string;
    stat = { ctime: 0, mtime: 0, size: 0 };

    constructor(path: string, mtime = 0) {
        super(path);
        const dot = this.name.lastIndexOf(".");
        this.basename = dot === -1 ? this.name : this.name.slice(0, dot);
        this.extension = dot === -1 ? "" : this.name.slice(dot + 1);
        this.stat.mtime = mtime;
    }
}

export class TFolder extends TAbstractFile {
    children: TAbstractFile[] = [];

    isRoot(): boolean {
        return this.path === "/";
    }
}

export function getAllTags(cache: { tags?: { tag: string }[] }): string[] | null {
    return cache.tags ? cache.tags.map((t) => t.tag) : null;
}

export function addIcon(): void {}

export class Notice {
    static messages: string[] = [];
    constructor(public message: string) {
        Notice.messages.push(message);
    }
}

// Vault model

interface NoteState {
    file: TFile;
    frontmatter: Record<string, unknown>;
    tags: string[];
}

interface IndexedNote {
    frontmatter?: Record<string, unknown>;
    tags?: { tag: string }[];
}

class FakeAdapter {
    files = new Map<string, string>();

    async read(path: string): Promise<string> {
        const content = this.files.get(path);
        if (content === undefined) throw new Error(`ENOENT: ${path}`);
        return content;
    }

    async write(path: string, data: string): Promise<void> {
        this.files.set(path, data);
    }

    async remove(path: string): Promise<void> {
        if (!this.files.delete(path)) throw new Error(`ENOENT: ${path}`);
    }
}

class FakeVault extends Events {
    notes = new Map<string, NoteState>();
    adapter = new FakeAdapter();
    private root = new TFolder("/");

    getRoot(): TFolder {
        return this.root;
    }

    getMarkdownFiles(): TFile[] {
        return [...this.notes.values()].map((n) => n.file).filter((f) => f.extension === "md");
    }

    getAbstractFileByPath(path: string): TAbstractFile | null {
        return this.notes.get(path)?.file ?? null;
    }
}

class FakeMetadataCache extends Events {
    indexed = new Map<string, IndexedNote>();

    getFileCache(file: TFile): IndexedNote | null {
        return this.indexed.get(file.path) ?? null;
    }
}

class FakeLeaf {
    view: unknown = null;
    constructor(private workspace: FakeWorkspace) {}

    async openFile(file: TFile): Promise<void> {
        this.workspace.activeFile = file;
        this.workspace.opened.push(file.path);
    }

    async setViewState(): Promise<void> {}
}

class FakeWorkspace extends Events {
    activeFile: TFile | null = null;
    opened: string[] = [];
    layoutReadyCallbacks: (() => void)[] = [];

    getActiveFile(): TFile | null {
        return this.activeFile;
    }

    getLeaf(): FakeLeaf {
        return new FakeLeaf(this);
    }

    getLeavesOfType(): FakeLeaf[] {
        return [];
    }

    getRightLeaf(): FakeLeaf | null {
        return null;
    }

    async revealLeaf(): Promise<void> {}

    detachLeavesOfType(): void {}

    onLayoutReady(callback: () => void): void {
        this.layoutReadyCallbacks.push(callback);
    }
}

export class App {
    vault = new FakeVault();
    metadataCache = new FakeMetadataCache();
    workspace = new FakeWorkspace();
    private clock = 1;

    fileManager = {
        processFrontMatter: async (
            file: TFile,
            fn: (frontmatter: Record<string, unknown>) => void,
        ): Promise<void> => {
            const note = this.vault.notes.get(file.path);
            if (!note) throw new Error(`No such note: ${file.path}`);
            fn(note.frontmatter);
            this.touch(note);
        },
    };

    // Test helpers

    addNote(
        path: string,
        options: { tags?: string[]; frontmatter?: Record<string, unknown>; mtime?: number } = {},
    ): TFile {
        const file = new TFile(path, options.mtime ?? this.clock++);
        const note: NoteState = {
            file,
            frontmatter: { ...options.frontmatter },
            tags: options.tags ?? [],
        };
        this.vault.notes.set(path, note);
        this.indexNow(note);
        return file;
    }

    frontmatter(path: string): Record<string, unknown> {
        const note = this.vault.notes.get(path);
        if (!note) throw new Error(`No such note: ${path}`);
        return note.frontmatter;
    }

    /** Simulate the user editing a note (content and/or tags). */
    edit(path: string, changes: { tags?: string[]; frontmatter?: Record<string, unknown> } = {}) {
        const note = this.vault.notes.get(path);
        if (!note) throw new Error(`No such note: ${path}`);
        if (changes.tags) note.tags = changes.tags;
        if (changes.frontmatter) Object.assign(note.frontmatter, changes.frontmatter);
        this.touch(note);
    }

    /** Simulate a change made while Obsidian was closed (no events fire). */
    editOffline(path: string, changes: { tags?: string[]; frontmatter?: Record<string, unknown> }) {
        const note = this.vault.notes.get(path);
        if (!note) throw new Error(`No such note: ${path}`);
        if (changes.tags) note.tags = changes.tags;
        if (changes.frontmatter) Object.assign(note.frontmatter, changes.frontmatter);
        note.file.stat.mtime = this.clock++;
        this.indexNow(note);
    }

    rename(oldPath: string, newPath: string): void {
        const note = this.vault.notes.get(oldPath);
        if (!note) throw new Error(`No such note: ${oldPath}`);
        this.vault.notes.delete(oldPath);
        const indexed = this.metadataCache.indexed.get(oldPath);
        this.metadataCache.indexed.delete(oldPath);
        note.file.path = newPath;
        note.file.name = newPath.split("/").pop() ?? newPath;
        this.vault.notes.set(newPath, note);
        if (indexed) this.metadataCache.indexed.set(newPath, indexed);
        this.vault.trigger("rename", note.file, oldPath);
    }

    delete(path: string): void {
        const note = this.vault.notes.get(path);
        if (!note) throw new Error(`No such note: ${path}`);
        this.vault.notes.delete(path);
        this.metadataCache.indexed.delete(path);
        this.vault.trigger("delete", note.file);
    }

    private touch(note: NoteState): void {
        note.file.stat.mtime = this.clock++;
        setTimeout(() => {
            if (this.vault.notes.get(note.file.path) !== note) return;
            this.indexNow(note);
            this.metadataCache.trigger("changed", note.file);
        }, INDEX_DELAY_MS);
    }

    private indexNow(note: NoteState): void {
        const frontmatter = JSON.parse(JSON.stringify(note.frontmatter)) as Record<string, unknown>;
        this.metadataCache.indexed.set(note.file.path, {
            frontmatter: Object.keys(frontmatter).length > 0 ? frontmatter : undefined,
            tags: note.tags.map((tag) => ({ tag })),
        });
    }
}

// Plugin & UI

export class Plugin {
    commands: Record<string, { id: string; name: string; callback: () => unknown }> = {};
    statusBarText = "";
    intervals: number[] = [];
    private storedData: unknown = null;

    constructor(
        public app: App,
        public manifest: { id: string; dir: string },
    ) {}

    async loadData(): Promise<unknown> {
        return this.storedData === null ? null : JSON.parse(JSON.stringify(this.storedData));
    }

    async saveData(data: unknown): Promise<void> {
        this.storedData = JSON.parse(JSON.stringify(data));
    }

    addCommand(command: { id: string; name: string; callback: () => unknown }) {
        this.commands[command.id] = command;
        return command;
    }

    addStatusBarItem() {
        return {
            setText: (text: string) => {
                this.statusBarText = text;
            },
            classList: { add: () => undefined },
            setAttribute: () => undefined,
            addEventListener: () => undefined,
        };
    }

    addSettingTab(): void {}
    registerEvent(): void {}
    registerInterval(id: number): number {
        this.intervals.push(id);
        return id;
    }
    registerView(): void {}
}

export class PluginSettingTab {
    containerEl = document.createElement("div");
    constructor(
        public app: App,
        public plugin: unknown,
    ) {}
}

export class Modal {
    contentEl = { empty: () => undefined, createEl: () => ({}) };
    constructor(public app: App) {}
    open(): void {}
    close(): void {}
}

export class FuzzySuggestModal<T> extends Modal {
    getItems(): T[] {
        return [];
    }
}

/** One control of a setting: remembers what each chained call was given. */
export class FakeControl {
    calls: Record<string, unknown[][]> = {};

    constructor(public kind: string) {
        return new Proxy(this, {
            get: (target, prop, proxy) =>
                prop in target
                    ? (target as any)[prop]
                    : (...args: unknown[]) => {
                          (target.calls[String(prop)] ??= []).push(args);
                          return proxy;
                      },
        });
    }

    /** The value last shown. */
    get value(): unknown {
        return this.calls.setValue?.at(-1)?.[0];
    }

    /** Simulate the user changing the value or clicking. */
    async change(value: unknown): Promise<void> {
        await (this.calls.onChange[0][0] as Handler)(value);
    }
    async click(): Promise<void> {
        await (this.calls.onClick[0][0] as Handler)();
    }
}

export class Setting {
    /** Every setting created since this was last cleared. */
    static all: Setting[] = [];
    name = "";
    desc = "";
    controls: FakeControl[] = [];

    constructor(_containerEl: unknown) {
        Setting.all.push(this);
    }

    setName(name: string): this {
        this.name = name;
        return this;
    }
    setDesc(desc: string): this {
        this.desc = desc;
        return this;
    }

    private add(kind: string, configure: (control: FakeControl) => unknown): this {
        const control = new FakeControl(kind);
        this.controls.push(control);
        configure(control);
        return this;
    }
    addText = (cb: Handler) => this.add("text", cb);
    addTextArea = (cb: Handler) => this.add("textarea", cb);
    addToggle = (cb: Handler) => this.add("toggle", cb);
    addDropdown = (cb: Handler) => this.add("dropdown", cb);
    addSlider = (cb: Handler) => this.add("slider", cb);
    addExtraButton = (cb: Handler) => this.add("extraButton", cb);
    addButton = (cb: Handler) => this.add("button", cb);
}

export class ItemView {
    app: App;
    containerEl = document.createElement("div");
    constructor(public leaf: { app: App }) {
        this.app = leaf.app;
        // Header and content, as in the app
        this.containerEl.append(document.createElement("div"), document.createElement("div"));
    }
    registerEvent(): void {}
}

/** The DOM helpers Obsidian adds, as far as the plugin's views use them. */
export function installDomHelpers(): void {
    const createDiv = (cls = ""): HTMLElement => {
        const el = document.createElement("div");
        el.className = cls;
        return el;
    };
    (window as any).createDiv = createDiv;
    Object.assign(HTMLElement.prototype, {
        createDiv(this: HTMLElement, cls?: string): HTMLElement {
            return this.appendChild(createDiv(cls));
        },
        createEl(this: HTMLElement, tag: string, options: { text: string }): HTMLElement {
            const el = this.appendChild(document.createElement(tag));
            el.textContent = options.text;
            return el;
        },
        setText(this: HTMLElement, text: string): void {
            this.textContent = text;
        },
        addClass(this: HTMLElement, cls: string): void {
            this.classList.add(cls);
        },
        empty(this: HTMLElement): void {
            this.replaceChildren();
        },
        onClickEvent(this: HTMLElement, listener: () => void): void {
            this.addEventListener("click", listener);
        },
    });
}

export class WorkspaceLeaf {}

export class Menu {
    addItem(): this {
        return this;
    }
    showAtPosition(): void {}
}

export const Platform = { isMobile: false };
