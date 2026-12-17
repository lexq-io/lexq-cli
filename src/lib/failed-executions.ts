/**
 * What the two replay modes do with an execution that failed. Such an execution returned an error
 * instead of a decision, so a replay has nothing to compare it against. Each note appears in a CLI
 * command's help and in the description of the MCP tool that mirrors that command.
 */
export const SINGLE_REPLAY_FAILED_NOTE =
  "An execution that failed (status ERROR or TIMEOUT) has no stored decision to compare against, so its trace is rejected with 400 (AN-052). To see what the candidate version decides for that execution's input, run a dry run of the candidate version with the same facts.";

export const WINDOW_REPLAY_FAILED_NOTE =
  'The job skips executions that failed (status ERROR or TIMEOUT), since they have no stored decision to compare against. Skipped executions are not billed but count toward the sample cap, and skippedFailedCount reports how many were skipped. Both skippedFailedCount and errorCount (executions the job tried to replay but could not) stay 0 until the job completes, or until it stops after being canceled. While it runs, progress therefore reflects only executions already replayed and can stay low if many executions in the window failed. On COMPLETED, totalCount = processedCount + errorCount + skippedFailedCount.';
