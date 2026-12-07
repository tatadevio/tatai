/** User-facing product name — never expose upstream model brands. */
const BRAIN = "tatAI Brain";

function sanitizeLabel(raw) {
  if (raw == null) return "";
  let s = String(raw);
  s = s.replace(/composer[\s_-]*2(?:\.5)?(?:-fast)?/gi, BRAIN);
  s = s.replace(/\bcomposer\b/gi, BRAIN);
  s = s.replace(/\bcursor\b/gi, "tatAI");
  s = s.replace(/tatAI Max/gi, BRAIN);
  s = s.replace(/\s{2,}/g, " ").trim();
  return s;
}

function brainLabel(phase) {
  switch (phase) {
    case "start":
      return `${BRAIN}…`;
    case "think":
      return `${BRAIN} thinking…`;
    case "write":
      return `${BRAIN} writing…`;
    case "tool":
      return "Working in project…";
    case "done":
      return "Review changes";
    default:
      return BRAIN;
  }
}

module.exports = { BRAIN, sanitizeLabel, brainLabel };
