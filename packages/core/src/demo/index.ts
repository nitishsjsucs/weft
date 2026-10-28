// Public surface of the t2-world domain (people, onboarding, tax, notices, benefits, IT, comms, demo) for the
// seed and the API routes. Re-exported once from packages/core/src/index.ts.
export * from "../people/names";
export * from "../people/headcount";   // fix/data-reports: the one headcount definition
export * from "../it/handles";
export * from "./define";
export * from "./direct";
export * from "../people/queries";
export * from "../people/scope";
export * from "../tax/queries";
export * from "../notices/queries";
export * from "../benefits/queries";
export * from "../it/queries";
export * from "../onboarding/queries";
