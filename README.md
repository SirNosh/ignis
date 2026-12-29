# Ignis

Ignis is a Chrome extension that lets you set up a fire simulation by describing it in plain English.

[FireMapSim](https://firesim.cs.gsu.edu) is a web front end for the DEVS-FIRE fire-spread simulator. It is a legacy research tool, and its interface is hard to use if you don't already know it: a burn is built from grid settings, ignition segments, fuel breaks and wind values, or loaded from a project file in a strict format. Ignis adds a chat panel beside it for people who are not technical. You type something like:

> Set up a one-hour burn near Wichita, Kansas, with an ignition line on the south side and wind 12 from the northeast.

Ignis works out the settings and puts the burn on the FireMapSim map. You can then ask for changes ("move the line 300 m north", "remove the fuel break") or draw them yourself.

![The drawing canvas, with ignition points, an ignition line and a fuel break](docs/canvas.png)

## How it works

Ignis works through the FireMapSim page itself, with no server and no changes to the site's code. It is a small custom harness that lets a language model operate the page through a fixed set of tools.

### The loop

`sidepanel.js` sends the conversation and the tool definitions to a model through [OpenRouter](https://openrouter.ai). If the model asks for tools, the extension runs them, adds the results to the conversation and calls the model again. The loop ends when the model replies without a tool call.

- **Step limit:** 12 model calls per message.
- **Provider retry:** if OpenRouter returns a provider error inside a normal response, the call is retried once per message. Other HTTP errors are shown without a retry.
- **Tool errors:** they go back to the model as results, so it can correct its arguments.

### The tools

| Tool | What it does |
|---|---|
| `detect_project_state` | Checks the page's DOM to see whether a project is already open. |
| `read_current_plan` | Reads the open project by triggering the page's own download button and capturing the file in memory. |
| `generate_plan` | Builds and validates a FireMapSim project file (`ignitionPlan.json`) from structured arguments. |
| `upload_plan` | Loads the last generated plan into the page. |

### Getting the plan into the page

FireMapSim's upload button uses a hidden file input. The content script (`content.js`) creates the project file in memory, assigns it to that input with the `DataTransfer` API and fires a `change` event, so the page handles it like a file the user picked. If a project is already open, Ignis reloads the tab first to clear the old lines.

### What the model does and what code does

The model interprets the request and picks the arguments, including grid cells for shapes such as "a line on the south side". It never writes the project file. Plain JavaScript handles:

- **Geocoding:** place names to coordinates, with OpenStreetMap Nominatim.
- **Projection:** latitude and longitude to EPSG:5070 (Conus Albers) and then to grid cells.
- **Validation:** allowed grid sizes, cell bounds and ignition modes. It also rejects a mode that would make FireMapSim ignite only the first of several lines.

### Drawing canvas

The pencil button opens a grid where you can place ignition points, ignition lines and fuel breaks, or erase them. It starts from the current plan if there is one. **Apply** uses the same `generate_plan` and `upload_plan` code without calling the model.

## Install

You need Chrome and an [OpenRouter API key](https://openrouter.ai/keys). There is no build step.

1. Clone or download this repository.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select the repository folder.
4. Open <https://firesim.cs.gsu.edu> and click the Ignis icon.
5. Click the gear icon, enter your OpenRouter key and a model name such as `anthropic/claude-sonnet-4.5`, and click **Commit**. The model must support tool calling.
6. Close and reopen the panel, then describe a burn.

## Files

```
manifest.json     Extension manifest (Manifest V3)
background.js     Opens the side panel; adds the content script to open tabs
sidepanel.*       Chat panel, system prompt, tool definitions, loop, canvas
content.js        Project detection and upload inside the FireMapSim page
options.*         Settings page for the API key and model name
lib/plan.js       Geocoding, plan assembly and validation
lib/proj.js       EPSG:5070 projection
lib/logger.js     In-memory session log, saved only when you export it
```

## Limits

- The model can misread a request. Check the map before you run a simulation.
- Ignis sets up the burn. You start the run in FireMapSim.
- It depends on FireMapSim's current page structure and file format, so a change to the site can break it.
- FireMapSim's grid uses EPSG:5070, so locations need to be in the contiguous United States.
- Custom fuel, slope and aspect data in an open project are dropped when Ignis applies a change, and projects with ignition wait times are not supported.
- Applying a drawing resets ignition speeds and modes to the defaults.
- `upload_plan` reports that the file was handed to the page. It does not confirm what the page drew.
- If several FireMapSim tabs are open, Ignis uses the first one it finds.
- There are no automated tests.

## Privacy

Your messages and plan data go to OpenRouter and the model provider you choose. Place names go to Nominatim. The extension's pages load fonts from Google Fonts. The API key is kept in Chrome's local extension storage and sent only to OpenRouter.

## Credits

FireMapSim and DEVS-FIRE are the work of Xiaolin Hu and Georgia State University. Ignis is an independent project and is not affiliated with or endorsed by them. Geocoding data is © OpenStreetMap contributors.

This is not a tool for planning or managing real fires.
