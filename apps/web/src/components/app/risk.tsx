import { Badge } from "@weft/ui/components";
import { PROPOSAL_CARD_TID } from "../../../../../packages/contracts/src/ext/ui-revamp-shell";
import { RISK_LEVEL_WORD, cardRiskLevel } from "./proposal-facts";

/**
 * A proposal's plain risk level (UI revamp feature 5): "Low risk", "Medium risk" or "High risk" from its tier. Only
 * High keeps a colour (feature 4 drops the coloured chips for the lower tiers); the tier code itself is an internal
 * detail behind the card's Details toggle, so it is only a data attribute here. `kind` lets a suggestion, stored with
 * no tier, still read Low.
 */
export function RiskLevelChip({ risk, kind }: { risk: string | null | undefined; kind?: string | null }) {
  const level = cardRiskLevel(risk, kind);
  if (!level) return null;
  return <Badge tone={level === "high" ? "red" : "gray"} size="sm" data-testid={PROPOSAL_CARD_TID.riskLevel} data-level={level} data-risk={risk ?? undefined}>{RISK_LEVEL_WORD[level]}</Badge>;
}
