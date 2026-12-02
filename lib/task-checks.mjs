// The task record owns check roles. Records predating --done keep their first-check meaning.
export const doneChecks = (record) => record.doneChecks ?? record.checks.slice(0, 1);
