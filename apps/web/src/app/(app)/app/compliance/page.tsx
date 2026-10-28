import { DomainGate } from "@/components/app/domain-gate";
import { ComplianceView } from "@/components/app/compliance/compliance-view";

export default function CompliancePage() {
  return (
    <DomainGate domain="tax" title="Taxes & Compliance" subtitle="State registrations, employer rates, agency notices, filings and the compliance calendar are not shared with your role. A payroll admin can answer questions about taxes and filings." testid="compliance-no-access">
      <ComplianceView />
    </DomainGate>
  );
}
