// Roles belong to entries, not command strings. Without explicit --done, only position zero
// is a done check, including in old records; a repeated command can still be a suite entry.
export const taskChecks = (record) => record.checks.map((command, index) => ({
  command,
  role: (record.doneChecks ? record.doneChecks.includes(command) : index === 0) ? 'done' : 'suite',
}));
export const doneChecks = (record) => taskChecks(record).filter((x) => x.role === 'done').map((x) => x.command);
