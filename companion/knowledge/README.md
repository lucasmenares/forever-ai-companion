# Server knowledge

Every `.md`, `.txt` or `.json` file in this folder is added to the AI's instructions with every question, and it takes priority over the built-in WoW Forever guide.
Files starting with `_` and this README are ignored.

Use it so the AI doesn't make up facts that depend on WoW Forever or your server. For example:

- `dungeons.md`: each dungeon's name, zone, entrance (x, y) and recommended level range.
- `zones.md`: quest zones by level range and faction.
- `notes.md`: Forever changes the model cannot know about.

Example `dungeons.md` (check every fact in the game first):

```
Name | Entrance zone (x, y) | Recommended level | Faction | Notes
Ragefire Chasm | Orgrimmar | 13-18 | Horde | Entrance inside the city
The Deadmines | Westfall (42, 72) | 17-26 | Alliance | Final boss: Edwin VanCleef
```
