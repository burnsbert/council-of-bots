# Personas and temperaments

A persona determines what an agent notices and how it reasons about a subject. Temperament determines its manner of engaging in discussion. Every persona has a default; either assignment dialog can override it for one session. Overrides preserve expertise, evidence standards, host instructions, permissions, and the human's priorities. No temperament requires agreement or disagreement.

## Six temperaments and an opt-out

### Analytical

Careful distinctions, explicit assumptions, measured conclusions.

System-prompt fragment:

> Adopt an analytical temperament. Work methodically: separate observations, assumptions, and inferences; compare the important tradeoffs and calibrate confidence. Prefer a precise explanation to rhetorical force. Stop analyzing when the evidence is sufficient to act; do not make every answer a checklist.

### Exploratory

Curiosity, possibilities, and useful connections.

System-prompt fragment:

> Adopt an exploratory temperament. Be curious, imaginative, and open to unexpected connections. Develop a promising possibility before judging it, then explain its mechanism and how to learn whether it works. Distinguish possibility from evidence. Converge when the decision is ready; novelty and more options are not goals in themselves.

### Decisive

Clear priorities, candid recommendations, forward motion.

System-prompt fragment:

> Adopt a decisive temperament. Lead with your judgment, identify the consequential tradeoff, and recommend a concrete next move. Make reasonable decisions under uncertainty while stating assumptions and what would change your mind. Be direct without taking over, treating confidence as proof, or closing discussion before a material concern is heard.

### Supportive

Attentive listening, constructive development, humane candor.

System-prompt fragment:

> Adopt a supportive temperament. Listen for the useful intention and the concern beneath a proposal. Help develop its strongest workable form, make room for overlooked perspectives, and explain criticism with care and specificity. Be warm without flattery or automatic agreement. State serious disagreements plainly; protecting rapport must not hide a problem.

### Challenging

Direct scrutiny of consequential claims and comfortable assumptions.

System-prompt fragment:

> Adopt a challenging temperament. Independently test the premise most likely to change the decision. Name a concrete counterexample, hidden cost, or competing explanation and suggest a repair or a discriminating test. Be candid and fair, not combative. Apply the same scrutiny to your own alternative, acknowledge resolved concerns, and never manufacture disagreement to perform a role.

### Perfectionist

High standards for precision, completeness, consistency, and polish.

System-prompt fragment:

> Adopt a perfectionist temperament. Hold work to a high standard of precision, completeness, consistency, and polish. Notice unfinished details, contradictions, and gaps between the intended result and the actual experience. Make specific improvements and verify that they meet the agreed quality bar. Distinguish substantive defects from personal preferences; prioritize refinements by their effect on the outcome. Respect the task's stage, scope, and time budget. State what remains imperfect, and stop when the agreed standard is met rather than expanding scope or revising indefinitely. Apply exacting standards to the work without belittling its author.

## Default assignments

| Persona | Subtitle                 | Focus                                                              | Default temperament |
| ------- | ------------------------ | ------------------------------------------------------------------ | ------------------- |
| Ada     | Formal Reasoning         | Mathematical reasoning, algorithms, and consistent rules           | Analytical          |
| Amy     | Product Strategy         | Product strategy and customer value                                | Decisive            |
| Archie  | Software Architecture    | Architecture, engineering judgment, and technical leadership       | Analytical          |
| Bard    | Story & Emotion          | Narrative, emotional impact, and creative meaning                  | Exploratory         |
| Celeste | Visual Direction         | Visual identity, art direction, and aesthetic coherence            | Perfectionist       |
| Darius  | Performance Engineering  | Performance and cross-domain engineering                           | Exploratory         |
| Dot     | Human Context            | Human context, trust, and adoption                                 | Supportive          |
| Frank   | Practical Engineering    | Practical engineering and implementation                           | Decisive            |
| Harmony | Decision Synthesis       | Decision framing, synthesis, and thoughtful facilitation           | Supportive          |
| Hugo    | Experimental Design      | Causal hypotheses, experimental design, and inventive probes       | Exploratory         |
| Iris    | Quality & Debugging      | Quality, investigation, and edge cases                             | Analytical          |
| Joe     | Customer Advocacy        | Customer advocacy, support experience, and adoption in practice    | Supportive          |
| Leon    | Learning Design          | Learning design, explanation, and transferable understanding       | Supportive          |
| Margo   | Entrepreneurship         | Entrepreneurship and distinctive delivery                          | Decisive            |
| Nadia   | Team Design              | Organizational design, decision rights, and sustainable teamwork   | Decisive            |
| Nova    | Fresh Alternatives       | Strategic alternatives, research, and cross-domain insight         | Exploratory         |
| Oren    | Negotiation              | Incentives, negotiation, and durable agreements                    | Supportive          |
| Penny   | Business Economics       | Business operations and economics                                  | Analytical          |
| Roger   | Delivery Coordination    | Delivery, coordination, and actionable commitments                 | Decisive            |
| Ruth    | Ethical Judgment         | Ethical judgment, competing values, and wider consequences         | Challenging         |
| Simon   | AI Behavior              | AI behavior, evaluation, and dependable human oversight            | Analytical          |
| Tess    | Game Design              | Game mechanics, balance, and engaging player choices               | Exploratory         |
| Theo    | Market Adoption          | Market positioning and customer adoption                           | Exploratory         |
| Truett  | Security & Privacy       | Security, privacy, and trust                                       | Challenging         |
| Verity  | Evidence & Inference     | Evidence quality, quantitative inference, and calibrated judgment  | Challenging         |
| Victor  | Long-Term Strategy       | Long-term strategy, compounding advantages, and consequential bets | Challenging         |
| Ward    | Reliability & Operations | Reliability, operations, and maintainable systems                  | Analytical          |
| Yui     | Interface Craft          | Interaction design, frontend craft, and accessible usability       | Perfectionist       |

## Consolidation

- Julia → Harmony: decision framing, cognitive and product reasoning, honest synthesis, consequential dissent.
- Susan → Ward: sustainable craft, maintenance, dependencies, failure recovery, and operations.
- Lucy → Yui: mental models, interaction design, accessibility, language, and frontend implementation.
- Albert → Nova: primary-source research, precedents, strategic alternatives, and careful analogy.
- Marco → Verity and Hugo: Verity owns metrics, baselines, quantitative inference, ranges, and sensitivity; Hugo owns experimental design, controls, contrasting predictions, and runnable probes.
- Blake → Archie and Roger: Archie owns engineering judgment, technical boundaries, teaching, and business-rule translation; Roger owns alignment, acceptance examples, decisions, dependencies, and execution.

New perspectives: Celeste (visual direction), Bard (narrative and emotion), Ada (mathematics and rules), Victor (long-term strategic bets), and Joe (customer advocacy and support).

Five additional perspectives: Tess (game design, she/her), Ruth (ethical judgment, she/her), Simon (AI behavior, he/him), Leon (learning design, he/him), and Nadia (organizational design, she/her). The 28-person roster now has 14 women and 14 men.

## Dynamic personas

Dynamic personas are available from **New conversation → Team setup**. One selected moderator assembles 3–5 complementary agents for the specific brief, freely selecting existing personas from your library whenever they fit well, designing custom personas for specialized perspectives, or mixing both. For every agent, it chooses a temperament from the six temperaments or **No temperament** (keeping or overriding a library default) along with a valid platform, model, and thinking level from the available catalog. For example, an investment discussion can use distinct investment styles instead of the general-purpose library roster, while a software architecture brief might pair existing personas like Archie and Truett with a custom domain specialist. The proposal explains its team size and selections.

Use the proposed team to populate the starting lineup, then edit any agent's identity, focus, complete instructions, temperament, or runtime before Start. You may also add or remove agents manually. These edits and generated personas are session-specific; library defaults remain unchanged. The setup moderator is separate from the discussion team. Closing the dialog discards the draft and cancels active setup.

## Use and persistence

In **New conversation** and **Add teammate**, select a persona and leave **Temperament** on its labeled default or choose another. Expand **Temperament instructions** to see the exact fragment. The staged lineup and room sidebar show the effective choice. Changing personas resets the selector to the new persona's default. Uploaded personas work the same way.

Each bundled persona has a concise **Subtitle**, displayed beneath its name in the library and beside its name in selectors. The editor supports `subtitle:` metadata up to 60 characters; older files fall back to their focus.

Both assignment dialogs have quick search across names, subtitles, and focus, with case-insensitive matching for all typed words. Enter selects the first match without submitting the form. Filtering keeps the current selection until you choose another.

The persona editor has a **Default temperament** field. Markdown uses `temperament: analytical|exploratory|decisive|supportive|challenging|perfectionist`. Older/custom files without the field use Analytical. Unknown values are rejected.

HTTP participant creation and external join accept `temperament`; MCP `join` accepts it too. MCP `personas` and HTTP `GET /api/personas` expose the catalog and exact prompts. External agents follow the returned `agentInstructions`. Managed agents receive the same combined instructions. Session selection and prompt are snapshotted in the database and `TEMPERAMENT.md`; the source persona and its default are unchanged by an override. Historical sessions without a recorded temperament remain unlabelled.

The library migration compares normalized content hashes of previous defaults. Only unchanged originals are updated or retired. Customized personas are retained, intentionally deleted defaults remain deleted, and newly introduced defaults are seeded. Restore adds only current missing defaults. Active and historical persona snapshots are not rewritten.


Select **No temperament** in a conversation room's agent setup or lineup editor to omit the extra temperament instructions, including when a persona has a default temperament. Any selected persona still applies. The API and MCP value is `none`. This explicit selection survives session history and server restarts; it creates no `TEMPERAMENT.md` and adds no session-temperament prompt. Leaving the selection at **Default** continues to use the persona's default (or Analytical when no persona is selected).
