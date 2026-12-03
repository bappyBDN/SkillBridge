/**
 * One source for the product name and logo mark (UI-04).
 *
 * The product is TalentForge everywhere a person can see it. Code identifiers,
 * package names and API paths keep their historic "skillbridge" names on
 * purpose; only visible text and logo marks come from here.
 */
export const BRAND = Object.freeze({
  name: "TalentForge",
  mark: "TF",
  tagline: "Skills · Evidence · Opportunity",
  copilot: "TalentForge Copilot",
  mcp: "TalentForge MCP",
  agentConsole: "TalentForge · Agent console",
});

/**
 * The TalentForge logo mark. Decorative by default (the visible product name
 * next to it is the accessible text); pass `label` when it stands alone.
 */
export function BrandMark({ className = "brand-mark", label }) {
  // Callers pass their existing mark class (sb-auth-mark, cr-brand-mark, …) so
  // each placement keeps its size; the text and logo are the same everywhere.
  return (
    <span
      className={className}
      aria-hidden={label ? undefined : "true"}
      role={label ? "img" : undefined}
      aria-label={label || undefined}
    >
      {BRAND.mark}
    </span>
  );
}
