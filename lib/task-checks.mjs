// Roles belong to entries, not command strings. Without explicit --done, only position zero
// is a done check, including in old records; a repeated command can still be a suite entry.
export const taskChecks = (record) => record.checks.map((command, index) => ({
  command,
  role: (record.doneChecks ? record.doneChecks.includes(command) : index === 0) ? 'done' : 'suite',
}));
// Literal prefix is intentional: no shell normalisation may turn a different judge into a match.
export function validateHarms(done, harms, noHarm, playbook) {
  if (harms.length && noHarm !== undefined) throw new Error('use --harm or --no-harm, not both');
  if (noHarm !== undefined && !noHarm.trim()) throw new Error('--no-harm needs a reason');
  for (const command of harms) {
    if (!done.some((d) => d.trim() && command.startsWith(`${d} `) && command.slice(d.length + 1).trim())) {
      throw new Error('harm case must begin with a declared done-check command');
    }
  }
  if (['feature', 'bug-fix'].includes(playbook) && !harms.length && !noHarm?.trim()) throw new Error('start needs --harm "<cmd>" or --no-harm "<why>"');
}

export const doneChecks = (record) => taskChecks(record).filter((x) => x.role === 'done').map((x) => x.command);
