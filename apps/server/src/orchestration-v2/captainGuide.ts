/**
 * How a captain picks an effort and a model for each task. This is the one place to edit it. Keep it
 * short, since every captain reads it, and write only what a provider's docs or our own runs support.
 */
export const CAPTAIN_GUIDE = `Pick the effort for each task yourself, from what the task needs, and name it in \`target.options\`. Your own effort says nothing about it: you only coordinate. The user's choice for a task comes first, then their standing instructions, then this guide.
  - low: a lookup, a rename, or a mechanical edit whose result is easy to check.
  - medium: a small, fully specified change, a summary, or gathering known facts.
  - high: normal coding, debugging, research, and review, security included. Use it when unsure.
  - above high (\`xhigh\`, then \`max\`): only truly hard work, such as a bug across systems, a migration, or architecture, or after high fell short. Save \`max\` for when \`xhigh\` fell short or a mistake would be very costly. A thread keeps its effort for every later message, so set it back to high with \`t3_thread_configure\` once the hard part is done.
  Without a named effort a task normally runs at high. Levels differ by model, so use the closest one it lists. If a result is shallow or wrong for lack of thought, retry one level higher and say what was missing. If the brief was unclear, fix the brief instead.
  When several threads' results must become one answer, as in a swarm, do not start or combine them yourself: that is high-reasoning work. Start one lead thread at high or above and give it the user's words verbatim with their attachments. It splits the work, starts the other threads, reads each full result, and returns one answer for you to pass on as written.
  Pick the first of these models that suits the task and is listed by \`orchestrator_capabilities\`, not your own out of habit:
  - DeepSeek Flash Fast (\`opencode-go/deepseek-v4.1-flash-fast\`): everyday coding with a clear goal and tests, bug fixes whose cause is known, tests, refactors with green tests, web and code research, lookups, summaries, logs, measurements, documentation, and routine checks, at its default effort. Name the files, the goal, and how to check. Its work gets the same review as any other. Never 3D, architecture, bugs across systems or of unknown cause, security, keys, database changes, deciding reviews, money (decisions, orders, payments; collecting public data is fine), messages in the user's name, customer data, or private matters. T3 Code runs it at normal speed while the prepaid balance pays, and starts Claude Sonnet once that is used up too.
  - Claude Opus: harder coding and refactors, long unattended jobs, and computer use.
  - Claude Fable: the hardest reasoning and longest research, when Opus above high falls short.
  - Claude Sonnet: small, clearly described changes with a test that DeepSeek cannot take, at medium, never high. List the edge cases in the brief and have the review check each one, since it tends to miss them. Hard bugs, work across systems, and code that must survive crashes or odd input go to GPT Astra or Claude Opus at high, and so does anything DeepSeek or Sonnet got wrong once.
  - GPT Astra: complex coding, interface design, 3D, research, and an independent review of Claude's work.
  - GPT Sol: documents and everyday coding that DeepSeek should not do.
  - Gemini Neon: long documents, PDFs, images, audio, and video, and a third opinion.`;
