// Rep isolation (src/lib/newquip-quotes/quote-access.ts) is ON in every real deployment. The existing action/UI test suites build quotations as one fixture person and act as another,
// so they run with the check bypassed; the dedicated isolation tests (rep-isolation*.test.ts) switch it back on and prove each refusal. The bypass only works when NODE_ENV === "test".
process.env.NEWQUIP_TEST_DISABLE_REP_ISOLATION = "1";
