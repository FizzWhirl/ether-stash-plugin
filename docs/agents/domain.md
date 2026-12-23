# Domain docs

One context: `CONTEXT.md` at the root is the glossary (where a skill says `GLOSSARY.md`, use it;
never start a second one), and `docs/adr/` holds the decisions.

- Before working in an area, read `CONTEXT.md` and the ADRs that touch it.
- Name a domain concept (an issue title, a proposal, a test name) by its glossary term, never by a
  word on its `_Avoid_` line (`scripts/check-avoid-words.mjs` checks the phrases of two words or
  more). A concept the glossary lacks is either language the project does not use or a gap: say
  which, and settle a gap with `/domain-modeling`.
- When what you propose contradicts an ADR, say so and why it is worth reopening:
  _Contradicts ADR-0007 (Play tiers), because …_
