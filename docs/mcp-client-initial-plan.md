# MCP client initial plan

**Status:** plan only. Not built.

Alfred should be able to call MCP servers the user adds in settings, the same way it already calls its own tools. The server’s tool list is the contract. A custom prompt per server is not.

## What the server already provides

An MCP server publishes tools. Each tool has a name, a description, and a JSON schema for its arguments. During a turn the model reads those descriptions, chooses a tool, and Alfred runs it. The server’s reply comes back as the tool result, and Alfred answers from that.

That description is the instruction. A second writeup of how to use the server goes stale when the server adds or renames a tool, and it competes with the schema the server just sent.

MCP also has server-authored prompt templates (`prompts/list`). Those are optional shortcuts inside the server. They are not a settings field Alfred needs in order to know the server exists.

The one optional line worth storing is **Use when**, for example “Home Assistant lights and scenes in the house.” Alfred appends it to that server’s tool descriptions so a vague tool name is easier to choose. Leave it blank when the server’s own descriptions are clear.

## Where it sits

Alfred has two surfaces that hand tools to the model: live voice tools, and the cascaded text session. Both should see the same MCP tools from one client, so a server works for talk and for typing.

On session start:

1. Read the saved servers and connect to each enabled one.
2. Ask the server for its current tools.
3. Register each tool under a prefixed name, such as `home.turn_on`, so it cannot collide with Alfred’s own tools.
4. Add one system line: call an MCP tool when it matches the request, and answer from its result.

A turn is the normal tool loop. The model chooses `home.turn_on`, Alfred sends that call to the server, and the reply uses whatever the server returned. Adding a server does not add a new hand-written Alfred tool for each action.

Reconnect and refresh the tool list when settings are saved. Cache the list for the session so a turn does not pay for a handshake.

## Transports

Two transports cover almost everything:

- **Local command.** Alfred starts a process and speaks MCP over stdin/stdout.
- **URL.** Alfred connects over streamable HTTP, with an optional bearer token.

Older SSE-only servers can wait.

## Settings

A new **MCP servers** section, same kind of box as providers: a list, not a prompt editor.

| Field | Role |
| --- | --- |
| Name | Label in the UI and prefix on tool names |
| Enabled | Leave a server configured and quiet |
| Transport | Command or URL |
| Command and arguments, or URL | How Alfred reaches it |
| Environment variables or header | Secrets stay here, never in a prompt |
| Use when | Optional one-line hint. Blank is normal |
| Status | Connected, tool count, or the last error |

Saving a server connects once and shows the tool names it advertised, so the list is visible before the next Talk turn.

A server can do whatever its credentials allow. Adding it is the permission. Alfred runs tools from enabled servers without a second confirmation. An “ask before writes” switch can come later.

If only a few servers are enabled, put every tool on the turn so the model can call the right one immediately. If the combined list grows past a few dozen tools, attach the servers whose **Use when** line matches the request and keep the others one lookup away. Skip that filter until the list is actually large.

## Build order

1. A small MCP client package: connect, list tools, call a tool, return text.
2. Save the server list in desktop settings, beside the settings the voice agent already reads.
3. Settings page: add, edit, enable, test the connection, show discovered tools.
4. Register those tools on the live voice path and the text session, with the one system line.
5. Say when a server did not answer, and do not invent the outcome.

## Out of this plan

No freeform prompt field. No per-tool instruction box. No new Alfred tool written by hand for each server action.
