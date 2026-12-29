/**
 * Says when a challenger is rejected with P-042 and what starting a test changes in the group.
 * Used in `lexq groups ab-test start --help` and in the description of lexq_ab_test_start.
 */
export const AB_TEST_START_NOTE =
  "A challenger that is not ACTIVE, whose effective start has not arrived, or whose effective end has passed is rejected (P-042). Starting a test cancels the group's pending scheduled deployment. If a test is already running, starting another replaces its challenger and traffic rate.";
