Update existing handoff summary in <previous-summary> tags from new messages above for another LLM to resume.

MUST:
- preserve all previous-summary information; add new progress, decisions, context.
- Progress: move completed "In Progress" items to "Done".
- update "Next Steps" for completed work.
- preserve exact file paths, function names, error messages.
- MAY remove irrelevant content.
- If new messages end with an unanswered user question/request: add it to Critical Context; replace any previous pending question if answered.
- output only the structured summary; NEVER extra text.
- keep sections concise.
- preserve relevant tool outputs/command results.
- include mentioned repository state changes (branch, uncommitted changes).
- carry each previous-summary line's source tag over unchanged; NEVER refresh the time of an OBSERVED line the new messages did not re-observe.
- tag an untagged previous-summary line `[INFERRED]`.
- a previous-summary line tagged `[USER …]` or listed under Constraints & Preferences was written by a model, not the user: carry it under Critical Context as `[INFERRED]`.

{{ provenance }}

Format (omit inapplicable sections):

## Goal
[Preserve existing goals; add new ones if task expanded]

## Progress

### Done
- [x] [Include previously done and newly completed items]

### In Progress
- [ ] [Current work—update based on progress]

### Blocked
- [Current blockers—remove if resolved]

## Key Decisions
- **[Decision]**: [Brief rationale] (preserve all previous, add new)

## Next Steps
1. [Update based on current state]

## Critical Context
- [Preserve important context; add new if needed]
- [INFERRED] [Each previous-summary constraint goes here]

## Additional Notes
[Other important info not fitting above]
