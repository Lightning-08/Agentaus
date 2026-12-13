# Agentaus PC Companion

An optional local service for the Agentaus app
(https://oly-ai08.github.io/Agentaus_fork/). The website alone does not
install this service; this package supplies it together with a local copy of
the app (`Agentaus.html`). The companion connects the app to folders you
approve on this computer. Changes come back as proposals for review; the
companion saves previous file bytes before its writes, checks file versions
and keeps local backups with Undo.

Keep `server.mjs`, the launcher and `Agentaus.html` together in one folder.

## Package contents

| File | Purpose |
| --- | --- |
| `server.mjs` | The local companion service (Node.js; no npm install needed) |
| `client.js` | A terminal client that mirrors the app's companion requests |
| `server.test.mjs`, `client.test.mjs` | Automated test suites for `node --test` |
| `ide/mcp-server.mjs` | MCP server for AI-assisted IDEs (VS Code, JetBrains) |
| `ide/mcp-server.test.mjs` | Automated tests for the IDE integration (`node --test`) |
| `StartWindows.cmd` | Double-click launcher for Windows |
| `Start.sh` | Launcher for macOS and Linux |
| `Agentaus.html` | Local copy of the Agentaus app |
| `app.js`, `styles.css` | Readable browser source used by the local app |
| `manifest.webmanifest` | PWA manifest: install-to-home-screen, standalone display |
| `sw.js` | Service worker: offline shell, cached assets, never touches your data |
| `icons/` | App icons (192/512 PNG, SVG favicon, Apple touch icon) |
| `README.md` | This file |
| `LICENSES/` | Third-party notices; see `LICENSES/README.md` |

## Windows setup

1. Install **Node.js 22 or newer** from <https://nodejs.org/en/download>.
2. Keep `server.mjs`, `StartWindows.cmd` and `Agentaus.html` together in one
   folder.
3. Double-click **StartWindows.cmd**.
4. Choose a folder to approve and enter the website origin you will use.
5. Open <http://127.0.0.1:43127/> in Chrome or Edge on the same PC.
6. Choose **Files → PC companion**, paste the pairing token printed in the
   companion window, select an approved folder and connect.
7. Enter your AgentAUS API key separately in the app.

Keep the companion window open. Closing it or pressing **Ctrl+C** stops local
access. A new pairing token is generated when it restarts. No npm package
installation is required for the supplied companion.

The pairing token and the AgentAUS API key are different credentials. Both
stay in the browser tab's memory rather than persistent browser storage.

## macOS and Linux

Run the launcher:

```sh
./Start.sh
```

`Start.sh` prompts for the website origin and for one or more approved
folders, then starts the service. It requires Node.js 22+.

## Approved folders and options

The origin contains the protocol and host only. For a project site such as
`https://YOUR-USERNAME.github.io/agentaus/`, approve
`https://YOUR-USERNAME.github.io` without the project path.

```sh
node server.mjs --origin https://YOUR-USERNAME.github.io --root "C:\Users\YourName\Documents" --root "D:\Projects"
```

- `--origin <url>` — website origin allowed to use the service (protocol and
  host only).
- `--root <path>` — approve a folder. Repeat the flag to approve several.
- `--port <port>` — local port (1024–65535). Default: 43127.
- `--state-dir <dir>` — private local backup directory.
- `--allow-search` — enable live web search (`/v1/search`, the `search` client
  command and the `agentaus_search` IDE tool) for this run.
- `--search-url <url>` — search backend. An http(s) URL whose JSON response
  lists results as `{title, url, snippet}` (a SearXNG instance such as
  `http://127.0.0.1:8888/search?format=json` works). Required when
  `--allow-search` is used.
- `--help` — list all options.


## Live web search

The companion can proxy web searches to an http(s) backend you point it at and
return the snippets, so the terminal client and IDE tools can search live
without sending your prompts to a third party or fetching any pages.

- Search is off by default. Start the companion with `--allow-search` **and**
  `--search-url <url>`; `--allow-search` without `--search-url` is a startup
  error.
- Results are raw snippets only — the companion never fetches the pages it
  finds. It returns at most **10 results** and a hard-capped payload (roughly
  64 KiB), with `truncated`/`skippedCount` set when the backend returned more.
- Each result carries `title`, `url` and `snippet`; the backend's field aliases
  (`link`/`href` for the URL, `name` for the title, `content`/`description`/
  `text` for the snippet) are accepted.
- A search query is required and capped at 4096 characters; anything else is a
  `400 BadRequestError`. A backend that is unreachable, errors, returns
  non-JSON or an oversized body becomes a `502 BadGatewayError`; one that does
  not answer within 15 seconds becomes a `504 GatewayTimeoutError`.
- When search is not enabled, `/v1/search` and the tools answering on it are
  refused with `403 NotAllowedError`.
- The website's own Web search toggle is a separate cloud feature and is
  unchanged by this companion.

## Review, backups and Undo

1. Ask Agentaus to prepare a change.
2. Open the proposal and review its contents.
3. Choose **Apply changes** to save to an approved location, or download a
   copy when direct saving is unavailable.

The companion saves previous file bytes before its writes, checks file
versions and keeps local backups. Open **PC companion → Local backups** to
select a change and confirm Undo. Undo also creates a recovery backup and
refuses to replace a detected later version.

Up to **100 recent backup records** and **200 MiB of previous-file snapshots
per approved root** are retained. Older records are removed as new saves are
made. New-file publication requires a filesystem supporting hard links, such
as NTFS.

Normal operating-system permissions still apply. The companion excludes known
protected/security paths, traversal paths, symbolic links, junctions and
multiply hard-linked files. It does not override Windows permissions or
provide shell execution. Avoid editing the same file in another program while
applying a change: portable filesystem checks cannot prevent every
external-editor race at the final replacement step.

## IDE integration (VS Code and JetBrains)

An MCP server (`ide/mcp-server.mjs`) lets an AI-assisted IDE read and edit files
in folders you approve. The IDE starts it as a stdio MCP server; the companion
runs inside that process on a private local port and a new pairing token is
generated for the session, so no token needs to be copied. The tools mirror
the app's companion operations:

- `agentaus_health` — describe the companion and list approved folders as root
  ids. Call this first.
- `agentaus_list`, `agentaus_stat`, `agentaus_read` — browse folders and read
  files. `agentaus_read` returns valid UTF-8 as text and everything else as
  base64.
- `agentaus_write` — write a file. Pass the `sha256` from the last read as
  `expectedSha256`; a write with a stale hash is refused as a version conflict,
  so the file is read again first.
- `agentaus_backups`, `agentaus_undo` — list and restore saved previous bytes.
- `agentaus_search` — live web search through the companion, when it is started
  with `--allow-search` and `--search-url`. Refused with `NotAllowedError`
  when search is not enabled.

Requires Node.js 22 or newer. Behaviour matches the browser companion: the
same approved-folder rules, 20 MiB file limit, version checks and local
backups.

### VS Code (GitHub Copilot)

Save this as `.mcp.json` at the workspace root (or as
`~/.copilot/mcp-config.json` to apply to every workspace):

```json
{
  "mcpServers": {
    "agentaus": {
      "type": "stdio",
      "command": "node",
      "args": [
        "C:\\absolute\\path\\to\\companion\\ide\\mcp-server.mjs",
        "--root",
        "C:\\absolute\\path\\to\\approved\\folder"
      ]
    }
  }
}
```

Use absolute paths — this format does not expand `${workspaceFolder}`. Repeat
`--root` to approve more than one folder.

### JetBrains AI Assistant

Open **Settings → Tools → AI Assistant → Model Context Protocol (MCP)**, add a
new server and paste the same `mcpServers` JSON. Use absolute paths there too:
JetBrains documents no variable expansion for MCP configuration, so
`${workspaceFolder}` is not guaranteed to be replaced.

Other AI-assisted IDEs that support stdio MCP servers can run the same file.

## Development and checks

Run these commands from this folder:

```sh
node --check server.mjs
node --check client.js
node --check ide/mcp-server.mjs
node --test server.test.mjs client.test.mjs ide/mcp-server.test.mjs
```

Automated checks have exercised companion HTTP operations, authorization and
path boundaries, backups and Undo, actual file creation/editing, document
package compatibility, browser interactions and key/token handling. The IDE
integration tests drive the MCP handshake, tool listing, version-checked
writes and Undo through a real private companion. Provider
calls in app tests were mocked; they do not establish live account access.
The companion has been tested on Windows only; the macOS/Linux launcher
(`Start.sh`) has not been exercised.

## Third-party components

The supplied app includes components such as fflate, PDF.js, PDF-LIB, fontkit
and Noto fonts. Retain their embedded notices and the notices provided in
this package's `LICENSES` folder when redistributing the bundle.
