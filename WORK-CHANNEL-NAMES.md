# Agent names

Agents get their first names from **Name Lists**: lists of ten first names. Names are session identifiers, not personas.

## Work channels

Each active membership occupies one of ten slots, A through J. The orchestrator counts toward the ten-agent maximum. A new member takes the first free slot and the name in that position of its platform's list: slot C takes the third name. A departing agent frees its slot, and remaining members keep theirs.

Existing memberships keep their names. A human can still override a name. Automatic names follow platform corrections within the same slot; manual names do not change.

## Conversations

A conversation agent added without a persona or a name gets a random first name. If Settings picks a list other than the default for its platform, it takes the first free name from that list instead.

## Name Lists

Open **Name Lists** in the sidebar to search, create, edit, duplicate and delete lists. Filter to **Defaults** for each platform's default list, or to **Themes** for the themed lists and the lists you made.

- Each platform has a default list, such as Codex Default. Default lists can be edited or reset to their original names, but not deleted. Their names start with their slot's letter (Alice in slot A), but other lists don't need to.
- Themed lists come with Council of Bots. Deleted themes can be restored, and edited ones reset.
- A list needs a title and exactly ten different first names made of letters, apostrophes or hyphens. Names from the bundled default persona library are reserved.
- Built-in lists you haven't edited pick up changes made in later versions of Council of Bots.

Your edits and lists are saved in `name-lists.json` in your data folder.

## Choose each platform's list

Open **Settings**, then **Agent names**. Choose a platform, then its name list. Saving applies to new members immediately; existing agents keep their names.

A list can serve one platform at a time, and the lists in use can't share a name, so a name always shows its platform. Council of Bots refuses a choice or an edit that would break this, and names the clashing name. Deleting a list a platform uses puts that platform back on its default list.

Earlier versions edited each platform's list in Settings. A list customized there becomes an edit of that platform's default list when you update.
