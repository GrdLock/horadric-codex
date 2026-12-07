# Use it from an AI assistant (MCP)

`hcodex mcp` is a [Model Context Protocol](https://modelcontextprotocol.io) server: it lets an AI assistant query
your indexes with the same commands as the [command-line tool](cli.md). This page covers what it serves, then how to
add it to each assistant.

## What it is

It serves the read-only commands (builds, search, get, refs, graph, path, placements, logic, fields, compare, diff,
history, near, values, triggers, variables, server text, calendar, emotes, dormant interactables, versions, unusual, near this spot, area history, name links, dangling, orphans, hash, enums, map coverage, GameBalance rows, server messages, pin matching, texture captures and their comparisons, cipher bench runs,
your watch lists and tripwires) as tools to any assistant that can start a local MCP server (the "stdio" kind).

- Each tool runs the matching `hcodex` command, so the answers match the CLI.
- Results leave out empty fields, and a long one comes in pages the assistant can step through.
- `hcodex` itself indexes, writes and sends nothing; the answers it gives go to your assistant's service like
  anything else you share with it.

## Set it up

Every setup below runs the same thing: `hcodex.exe` with the arguments `mcp --build "3.3.0 live"`. `--build` picks
the build a question uses when it doesn't name one; use the name you gave yours.

`hcodex.exe` is in `%LOCALAPPDATA%\Horadric Codex` when you used the installer, in the folder you unzipped for the
portable app, or in `target\release` when you built it yourself. The commands below expect its path in `$hc`:

```powershell
$hc = "$env:LOCALAPPDATA\Horadric Codex\hcodex.exe"
```

### The JSON most apps use

Most apps that are set up with a file use this JSON. If the file already has an `mcpServers` section, add the
`horadric-codex` entry to it. JSON needs every backslash doubled, and `<you>` is your Windows user name:

```json
{
  "mcpServers": {
    "horadric-codex": {
      "command": "C:\\Users\\<you>\\AppData\\Local\\Horadric Codex\\hcodex.exe",
      "args": ["mcp", "--build", "3.3.0 live"]
    }
  }
}
```

Restart the app after editing its file. Then ask things like "what references Actor/Example, and under which
conditions is it placed in the world?"

### Claude Code

```powershell
claude mcp add --transport stdio --scope user horadric-codex -- "$hc" mcp --build "3.3.0 live"
```

`--scope user` makes it available in every folder; leave it out to add it to the current project only.
`claude mcp list` checks it.

## Each assistant

### Claude Desktop

1. Open the menu at the top left of the app and choose **Help → Troubleshooting → Enable Developer Mode**.
2. Open the menu again and choose **Developer → Open App Config File**, which opens
   `%APPDATA%\Claude\claude_desktop_config.json`.
3. Add the JSON above and save the file.
4. Quit Claude completely (from the tray icon too) and start it again.

### ChatGPT desktop app and OpenAI Codex CLI

```powershell
codex mcp add horadric-codex -- "$hc" mcp --build "3.3.0 live"
```

This writes to `%USERPROFILE%\.codex\config.toml`, which the ChatGPT desktop app reads too. In the app you can also
use Settings → MCP servers → **Add server** → STDIO. To edit the file by hand:

```toml
[mcp_servers.horadric-codex]
command = 'C:\Users\<you>\AppData\Local\Horadric Codex\hcodex.exe'
args = ["mcp", "--build", "3.3.0 live"]
```

ChatGPT in a browser connects only to servers on the internet, so it can't start `hcodex` on your PC.

### Gemini CLI

```powershell
gemini mcp add -s user horadric-codex "$hc" mcp -- --build "3.3.0 live"
```

The `--` keeps Gemini from reading `--build` as its own option, and `-s user` makes it available in every folder.

### Antigravity CLI

**Antigravity CLI** (`agy`), which replaced Gemini CLI for most accounts, has no add command: put the JSON above in
`~/.gemini/config/mcp_config.json` and type `/mcp` to reload.

### Grok Build

Grok Build is xAI's command-line assistant.

```powershell
grok mcp add horadric-codex -- "$hc" mcp --build "3.3.0 live"
```

`grok mcp list` checks it. Grok Build also picks up servers you added to Claude Code or Cursor. Grok on the web and
the xAI API connect only to servers on the internet.

### GitHub Copilot

For VS Code and Copilot CLI: add the entry to `%USERPROFILE%\.copilot\mcp-config.json`, with two more fields
Copilot expects:

```json
{
  "mcpServers": {
    "horadric-codex": {
      "type": "stdio",
      "command": "C:\\Users\\<you>\\AppData\\Local\\Horadric Codex\\hcodex.exe",
      "args": ["mcp", "--build", "3.3.0 live"],
      "tools": ["*"]
    }
  }
}
```

### Cursor

Put the JSON above in `%USERPROFILE%\.cursor\mcp.json` (every project) or `.cursor\mcp.json` in a project.

### Devin Desktop and Devin CLI

Devin Desktop was formerly Windsurf.

```powershell
devin mcp add -s user horadric-codex -- "$hc" mcp --build "3.3.0 live"
```

### Other apps

Anything that can start a local MCP server works with the same command and arguments.

- In Zed it's Settings → AI → MCP Servers → **Add Local Server**.
- In LM Studio, the Program tab → Install → **Edit mcp.json**, which takes the JSON above.
