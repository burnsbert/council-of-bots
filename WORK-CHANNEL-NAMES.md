# Agent names

Agents get their first names from **Name Lists**: lists of twelve first names. Names are session identifiers, not personas.

## Work channels

Each active membership occupies one of twelve slots, A through L. A new member takes the first free slot and the name in that position of its platform's list: slot C takes the third name. A departing agent frees its slot, and remaining members keep theirs.

The orchestrator doesn't hold a slot, so a channel can have twelve agents plus the orchestrator. An agent that becomes the orchestrator gives up its slot and its name, and goes by the orchestrator's name: Orchestrator unless you change it in **Settings**. The next agent to join takes the freed slot and its name. An invited agent that stops orchestrating takes the first free slot and that slot's name; if all twelve slots are taken, remove an agent first. A launched orchestrator leaves the channel when it stops orchestrating. The orchestrator's name can't be changed per channel, and no other agent can use it.

Existing memberships keep their names. A human can still override a name. Automatic names follow platform corrections within the same slot; manual names do not change.

## Conversations

A conversation agent added without a persona or a name gets a random first name. If its platform is assigned a list other than its default, it takes the first free name from that list instead.

## Name Lists

Open **Name Lists** in the sidebar to search, create, edit, duplicate and delete lists. Filter to **Defaults** for each platform's default list, or to **Themes** for the themed lists and the lists you made.

- Each platform has a default list, such as Codex Default. Default lists can be edited or reset to their original names, but not deleted. Their names start with their slot's letter (Alice in slot A), but other lists don't need to.
- Themed lists come with Council of Bots. Deleted themes can be restored, and edited ones reset.
- A list needs a title and exactly twelve different first names made of letters, apostrophes or hyphens. Names from the bundled default persona library are reserved.
- Built-in lists you haven't edited pick up changes made in later versions of Council of Bots.

Your edits and lists are saved in `name-lists.json` in your data folder.

## Choose each platform's list

Open **Name Lists**, then the **Assign to platforms** tab. Choose a list for each platform, then **Save assignments**. Saving applies to new members immediately; existing agents keep their names.

Several platforms can use the same list: work-channel slots are channel-wide, so each agent takes a different name from it. Different lists in use can't share a name, though, or two agents could need the same one, and none of them can include the orchestrator's name. Council of Bots refuses a choice or an edit that would break this, and names the clashing name. Deleting a list a platform uses puts that platform back on its default list.
