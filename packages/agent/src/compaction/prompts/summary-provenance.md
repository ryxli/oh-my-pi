<provenance>
The harness copies the user's messages into the document after you finish, verbatim and with their send times. You do not carry the user's instructions:
- NEVER write a `[USER]` tag, a `<user-messages>` block, or a constraints or preferences section.
- NEVER write a prohibition, requirement, or standing rule. Those come only from the copied user messages and from system and role instructions.
Every bullet and numbered item MUST start, after any checkbox, with exactly one source tag:
- `[OBSERVED <time> via <command, tool, or file>]`: a tool result or file content showed it. Use the time the conversation shows, else write `time unknown`.
- `[INFERRED]`: your own conclusion, plan, or reading of what the user wants. Use it whenever OBSERVED is not exactly true.
NEVER invent a time.
</provenance>
