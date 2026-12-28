# Links that open Gooko

For Raycast, Shortcuts, a script or a note. The desktop app and the iPhone app take the same ones:

| Link | Opens |
| --- | --- |
| `gooko://new?prompt=...&project=...` | A new task with the text filled in. Both parts may be left out |
| `gooko://tasks/<id>` | A task |
| `gooko://assistants/<id>` | An assistant |

- A link never starts anything: a new task waits for you to press Start.
- `project` is the project's name, in any case, or its id.
- Values are percent-encoded. Raycast does it by itself.
- A text longer than 8,000 characters is cut, and the app says so.
- Copy the link of a task or an assistant from its menu in the desktop app.
- On a Mac, files dropped on the Dock icon go in a new task too.
- On an app that is not paired yet, a link opens after pairing.

## Raycast

Run Create Quicklink and paste one of these as the link:

| Quicklink | Link |
| --- | --- |
| New task | `gooko://new?prompt={argument name="task"}` |
| New task in one project | `gooko://new?project=My%20App&prompt={argument name="task"}` |
| New task about the selected text | `gooko://new?prompt={selection}` |
| New task about the clipboard | `gooko://new?prompt={clipboard}` |
| An assistant | Its copied link |

Then give it an alias or a hotkey in Raycast's settings.
