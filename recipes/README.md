# Recipes

One short recipe per agent tool: a paragraph to paste into the agent's instructions so it asks the person through Showby, and the command that wakes it when it has stopped and its answer comes.

| Recipe                           | For                        | Checked                             |
| -------------------------------- | -------------------------- | ----------------------------------- |
| [claude-code.md](claude-code.md) | Claude Code                | 2026-11-28, Claude Code 2.1.332     |
| [codex.md](codex.md)             | Codex CLI                  | 2026-11-28, codex-cli 0.172.0       |
| [script.md](script.md)           | A person or a plain script | Uses only the `showby` command line |

The tool recipes were checked on Linux by running real sessions: reading the session id from inside, resuming that session by id with a new prompt, and trying to resume it while it was still open. The Windows forms of the wake commands are written out but not yet checked.

With a remote Showby, each agent gets its own token, made with `--scope ask --scope watch --project <project>`; each recipe ends with the details.

A recipe wakes only a session that has stopped. Each one says what its tool does when the session is still open, and how the wake avoids running a second copy.

## Wanted

These need someone to check how a stopped session is resumed by id, and what happens when it is still open, before a recipe is written:

- opencode
- cursor-agent
- T3 Code

To add one, follow the shape of [claude-code.md](claude-code.md): the paragraph, how the agent learns its own session id, the resume command and the permissions it runs with, and what you checked about a session that is still open. Say the version and date you checked it with.
