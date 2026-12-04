<provenance>
Every bullet and numbered item MUST start, after any checkbox, with exactly one source tag:
- `[USER <date> "<short verbatim quote>"]`: the user said it. Quote the user's own words. Use the date the conversation shows, else write `undated`.
- `[OBSERVED <time> via <command, tool, or file>]`: a tool result or file content showed it. Use the time the conversation shows, else write `time unknown`.
- `[INFERRED]`: your own conclusion, plan, or guess. Use it whenever neither other tag is exactly true.
NEVER invent a quote, date, or time. NEVER tag your own statement, or another agent's, as USER.

Constraints & Preferences accepts `[USER …]` items only. Each MUST end with its scope: `(scope: this task)`, `(scope: this session)`, or `(scope: standing)`.
- `standing` requires the user's words to say so ("always", "never", "from now on"). An instruction about the current moment ("not right now", "hold off on X") is `this task`; omit it once that task is done.
- NEVER widen a user instruction beyond its words: "don't message Fran right now" is not "never contact other agents".
- NEVER write a prohibition or requirement that has no user quote.
- Omit a constraint that contradicts the system or role instructions visible to you; those stay in force without this document.
</provenance>
