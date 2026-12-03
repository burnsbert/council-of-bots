// The left sidebar lists conversations and work channels without their
// archived ones, unless "Include archived" is on. That holds with or without
// anything typed in the search box.
export function archivedFilter(items, { includeArchived = false } = {}) {
  return items.filter((i) => !i.archived || includeArchived);
}

// Both lists show open items first, then an "Archived" group.
export function splitArchived(items) {
  return { open: items.filter((i) => !i.archived), archived: items.filter((i) => i.archived) };
}

// The two options under the search box stick between visits. Archived items
// start hidden; searching message text starts on.
const searchKeys = { includeArchived: "council-search-include-archived", matchContents: "council-search-match-contents" };
const searchDefaults = { includeArchived: false, matchContents: true };

export function loadSearchOptions(storage) {
  const read = (name) => {
    try {
      const saved = storage.getItem(searchKeys[name]);
      return saved === "1" ? true : saved === "0" ? false : searchDefaults[name];
    } catch {
      return searchDefaults[name];
    }
  };
  return { includeArchived: read("includeArchived"), matchContents: read("matchContents") };
}

// Storage can be blocked; the option then only lasts for this visit.
export function saveSearchOption(storage, name, on) {
  try {
    storage.setItem(searchKeys[name], on ? "1" : "0");
  } catch {}
}
