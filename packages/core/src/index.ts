export * from "./shared/index";
export { commands } from "./commands/index";
export { commandDomain, proposalVisible } from "./commands/domains";
export { handlers } from "./handlers/index";
export * as payroll from "./payroll/index";
export * as offboarding from "./offboarding/cases";
export * as expenses from "./expenses/index";   // wave 3 (w3-expenses)
export * as lifeEvents from "./life-events/index";   // wave 4 (w4-parity-people)
export { complianceNoticeVariant } from "./compliance/script-variant";   // wave 4 (w4-parity-compliance), the scripted variant chooser
export * as complianceRules from "./compliance/rules";   // the filing and deposit due-date rules (the rich seed dates its filed returns and deposits with them)
export * from "./demo/index";
export { REPORT_CATALOG, type CatalogEntry } from "./commands/w4-admin";   // wave 4 (w4-parity-admin): the Reports screen catalog
export { offerLetterFor } from "./portal/offers";   // the rich seed writes sent offers' letters with the app's own template
export { confidentialityText } from "./documents/templates";
export { routeRequest } from "./time-off/store";   // the rich seed routes its time-off history the way time_off.submit routes a request
export { cobraNotice, COBRA_FROM } from "./offboarding/steps";   // the rich seed writes its leavers' COBRA notices with the step's own template
