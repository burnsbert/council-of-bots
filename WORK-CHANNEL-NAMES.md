# Agent names

Agents get their first names from **Name Lists**: lists of twelve first names. Names are session identifiers, not personas. Each platform has a primary list and, optionally, a secondary list, which together make its names: twelve, or twenty-four with a secondary.

## Work channels

Each active membership occupies one of twelve slots, A through L, and a channel holds at most twelve agents plus the orchestrator at once. A platform's names are its primary list's twelve, followed by its secondary list's twelve if it has one; the extra names are more to choose from, not more slots. A new member takes the first name in its platform's list that nobody holds and whose slot is free: slot C takes the third name of the primary list. A name from the secondary list takes the first free slot. With **Pick agent names at random** on, it takes a random name from the whole list instead, under the same rules. A departing agent frees its slot, and remaining members keep theirs. A name a current member holds is never given again, even if a shared list has it at another position. The departed agent's name is retired in that channel: a later agent skips it, unless every free name is retired, in which case it takes the first free one. If Socrates leaves a channel where Plato is still a member, the next agent on the same list gets Aristotle rather than Socrates. An agent that joins with a name it chose takes the first free slot (A through L), whatever is retired.

With **Pick agent names at random** on in **Settings**, a new member takes a random free name instead of the first, chosen from every name in its platform's list that no current member holds and no departed member retired (or from the retired ones, if nothing else is left). Off by default.

The orchestrator doesn't hold a slot, so a channel can have twelve agents plus the orchestrator. An agent that becomes the orchestrator gives up its slot and its name, and goes by the orchestrator's name: Orchestrator unless you change it in **Settings**. The next agent to join takes the freed slot and its name. An invited agent that stops orchestrating takes the first free slot and that slot's name; if all twelve slots are taken, remove an agent first. A launched orchestrator leaves the channel when it stops orchestrating. The orchestrator's name can't be changed per channel, and no other agent can use it.

Existing memberships keep their names. A human can still override a name. Automatic names follow platform corrections within the same slot; manual names do not change.

## Conversations

A conversation agent added without a persona or a name gets a random first name. If its platform is assigned a primary or secondary list other than its default, it takes the first free name from the combined list instead, or a random free one with **Pick agent names at random** on.

## Name Lists

Open **Name Lists** in the sidebar to search, create, edit, duplicate and delete lists. Filter to **Defaults** for each platform's default list, or to **Themes** for the themed lists and the lists you made.

- Each platform has a default list, such as Codex Default. Default lists can be edited or reset to their original names, but not deleted. Their names start with their slot's letter (Alice in slot A), but other lists don't need to.
- Themed lists come with Council of Bots. Deleted themes can be restored, and edited ones reset.
- A list needs a title and exactly twelve different first names made of letters, apostrophes or hyphens. Names from the bundled default persona library are reserved.
- Built-in lists you haven't edited pick up changes made in later versions of Council of Bots.

Your edits and lists are saved in `name-lists.json` in your data folder.

## Choose each platform's list

Open **Name Lists**, then the **Assign to platforms** tab. Choose a primary list for each platform and, if you want twenty-four names, a secondary list (**None** by default, which keeps just the primary's twelve), then **Save assignments**. A platform's secondary list must differ from its primary. Saving applies to new members immediately; existing agents keep their names.

Several platforms can use the same list: work-channel slots are channel-wide, so each agent takes a different name from it. Different lists in use, primary or secondary, can't share a name, though, or two agents could need the same one, and none of them can include the orchestrator's name. Council of Bots refuses a choice or an edit that would break this, and names the clashing name. Deleting a list a platform uses puts that platform back on its default list, or removes it as the platform's secondary.
