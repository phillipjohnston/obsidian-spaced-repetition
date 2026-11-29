// English

export default {
    // main.ts
    OPEN_NOTE_FOR_REVIEW: "Open a note for review",
    REVIEW_EASY_FILE_MENU: "Review: Easy",
    REVIEW_GOOD_FILE_MENU: "Review: Good",
    REVIEW_HARD_FILE_MENU: "Review: Hard",
    REVIEW_NOTE_EASY_CMD: "Review note as easy",
    REVIEW_NOTE_GOOD_CMD: "Review note as good",
    REVIEW_NOTE_HARD_CMD: "Review note as hard",
    RESET_NOTE_CMD: "Reset note review progress",
    POSTPONE_NOTE_CMD: "Postpone note review",
    POSTPONE_LONG_NOTE_CMD: "Postpone note review (long)",
    DOUBLE_INTERVAL_CMD: "Double interval",
    DOUBLE_INTERVAL_SCHEDULE_CMD: "Double interval and schedule review",
    SKIP_NOTE_CMD: "Skip note review",
    NOTE_IN_IGNORED_FOLDER: "Note is saved under ignored folder (check settings).",
    PLEASE_TAG_NOTE: "Please tag the note appropriately for reviewing (in settings).",
    RESPONSE_RECEIVED: "Response received.",
    NOTE_RESET: "Note review progress has been reset.",
    NO_DECK_EXISTS: "No deck exists for ${deckName}",
    ALL_CAUGHT_UP: "You're all caught up now :D.",

    // settings.ts
    SETTINGS_HEADER: "Spaced Repetition Plugin - Settings",
    CHECK_WIKI: 'For more information, check the <a href="${wiki_url}">wiki</a>.',
    FOLDERS_TO_IGNORE: "Folders to ignore",
    FOLDERS_TO_IGNORE_DESC: "Enter folder paths separated by newlines i.e. Templates Meta/Scripts",
    NOTES: "Notes",
    TAGS_TO_REVIEW: "Tags to review",
    TAGS_TO_REVIEW_DESC: "Enter tags separated by spaces or newlines i.e. #review #tag2 #tag3.",
    OPEN_RANDOM_NOTE: "Open a random note for review",
    OPEN_RANDOM_NOTE_DESC: "When you turn this off, notes are ordered by importance (PageRank).",
    AUTO_NEXT_NOTE: "Open next note automatically after a review",
    DISABLE_FILE_MENU_REVIEW_OPTIONS:
        "Disable review options in the file menu i.e. Review: Easy Good Hard",
    DISABLE_FILE_MENU_REVIEW_OPTIONS_DESC:
        "After disabling, you can review using the command hotkeys. Reload Obsidian after changing this.",
    MAX_N_DAYS_REVIEW_QUEUE: "Maximum number of days to display on right panel",
    MIN_ONE_DAY: "The number of days must be at least 1.",
    VALID_NUMBER_WARNING: "Please provide a valid number.",
    UI_PREFERENCES: "UI Preferences",
    INITIALLY_EXPAND_SUBDECKS_IN_TREE: "Deck trees should be initially displayed as expanded",
    INITIALLY_EXPAND_SUBDECKS_IN_TREE_DESC:
        "Turn this off to collapse nested decks in the same card. Useful if you have cards which belong to many decks in the same file.",
    ALGORITHM: "Algorithm",
    CHECK_ALGORITHM_WIKI:
        'For more information, check the <a href="${algo_url}">algorithm implementation</a>.',
    BASE_EASE: "Base ease",
    BASE_EASE_DESC: "minimum = 130, preferrably approximately 250.",
    BASE_EASE_MIN_WARNING: "The base ease must be at least 130.",
    LAPSE_INTERVAL_CHANGE: "Interval change when you review a flashcard/note as hard",
    LAPSE_INTERVAL_CHANGE_DESC: "newInterval = oldInterval * intervalChange / 100.",
    EASY_BONUS: "Easy Bonus",
    EASY_BONUS_DESC:
        "The easy bonus allows you to set the difference in intervals between answering Good and Easy on a flashcard/note (minimum = 100%).",
    EASY_BONUS_MIN_WARNING: "The easy bonus must be at least 100.",
    MAX_INTERVAL: "Maximum interval in days",
    MAX_INTERVAL_DESC: "Allows you to place an upper limit on the interval (default = 100 years).",
    MAX_INTERVAL_MIN_WARNING: "The maximum interval must be at least 1 day.",
    MAX_LINK_CONTRIB: "Maximum link contribution",
    MAX_LINK_CONTRIB_DESC:
        "Maximum contribution of the weighted ease of linked notes to the initial ease.",
    GEOMETRIC_NOTE_FACTOR: "Geometric note factor",
    GEOMETRIC_NOTE_FACTOR_DESC:
        "The multiplication factor for geometric note intervals (default = 2.91, based on gwern's research)",
    GEOMETRIC_NOTE_FACTOR_MIN_WARNING: "The factor must be at least 1.01.",
    GEOMETRIC_NOTE_FIRST_REVIEW_INTERVAL: "Geometric note first review interval",
    GEOMETRIC_NOTE_FIRST_REVIEW_INTERVAL_DESC:
        "The interval (in days) for the first review of geometric notes after the initial quick review (default = 30 days)",
    GEOMETRIC_NOTE_FIRST_REVIEW_INTERVAL_MIN_WARNING: "The interval must be at least 1 day.",
    PERIODIC_NOTE_DEFAULT_INTERVAL: "Periodic note default interval",
    PERIODIC_NOTE_DEFAULT_INTERVAL_DESC:
        "The default review interval (in days) for new periodic notes when not specified in frontmatter (default = 30 days)",
    PERIODIC_NOTE_DEFAULT_INTERVAL_MIN_WARNING: "The interval must be at least 1 day.",
    LOGGING: "Logging",
    DISPLAY_DEBUG_INFO: "Display debugging information on the developer console?",
    RESET_DEFAULT: "Reset to default",

    // due-today-view.ts
    CLOSE: "Close",
    DUE_TODAY_VIEW_TITLE: "Due Today",
    DUE_TODAY_OPEN_CMD: "Open Due Today pane",
    DUE_TODAY_OVERDUE: "Overdue",
    DUE_TODAY_NEW: "New",
    DUE_TODAY_EMPTY: "Nothing due today",
    DUE_TODAY_COUNT: "${count} due",
    DUE_TODAY_SHOW_NEW_NOTES: "Show new notes in Due Today pane",
    DUE_TODAY_SHOW_NEW_NOTES_DESC:
        "When enabled, unscheduled (new) notes are shown in the Due Today pane alongside scheduled notes.",
    AUTO_MARK_REVIEWED_HEADER: "Auto-Mark Reviewed",
    AUTO_MARK_REVIEWED_STANDARD: "Auto-mark Standard notes as reviewed",
    AUTO_MARK_REVIEWED_STANDARD_DESC:
        "Sets 'reviewed' frontmatter to today's date after reviewing a Standard note (positive ease), when the new interval is within the threshold.",
    AUTO_MARK_REVIEWED_PERIODIC: "Auto-mark Periodic notes as reviewed",
    AUTO_MARK_REVIEWED_PERIODIC_DESC:
        "Sets 'reviewed' frontmatter to today's date after reviewing a Periodic note (zero ease), when the new interval is within the threshold.",
    AUTO_MARK_REVIEWED_GEOMETRIC: "Auto-mark Geometric notes as reviewed",
    AUTO_MARK_REVIEWED_GEOMETRIC_DESC:
        "Sets 'reviewed' frontmatter to today's date after reviewing a Geometric note (negative ease), when the new interval is within the threshold.",
    AUTO_MARK_REVIEWED_THRESHOLD: "Interval threshold (days)",
    AUTO_MARK_REVIEWED_THRESHOLD_DESC:
        "Maximum new interval in days for a note to be auto-marked as reviewed. Notes scheduled further than this will not be marked. Default: 30.",
    AUTO_MARK_REVIEWED_THRESHOLD_MIN_WARNING: "The threshold must be at least 1 day.",
    AUTO_MARK_REVIEWED_DUE_DATE_THRESHOLD: "Due date threshold (days)",
    AUTO_MARK_REVIEWED_DUE_DATE_THRESHOLD_DESC:
        "Maximum number of days until the next due date for a note to be auto-marked as reviewed. Notes due further than this will not be marked. Default: 30.",
    DEFAULT_NOTE_TYPE: "Default review type for new notes",
    DEFAULT_NOTE_TYPE_DESC:
        "The scheduling algorithm applied to new notes that have no sr-type frontmatter. Notes with an explicit sr-type always use that type.",
    DEFAULT_NOTE_TYPE_STANDARD: "Standard (SR)",
    DEFAULT_NOTE_TYPE_GEOMETRIC: "Geometric",
    DEFAULT_NOTE_TYPE_PERIODIC: "Periodic",
};
