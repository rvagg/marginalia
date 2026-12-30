// Keeps the settings of whoever runs the tests out of them, or of the agent or
// git hook that does. A hook sets GIT_DIR and GIT_INDEX_FILE, which would have
// the tests stage and commit in the repository it runs for.
for (const name of Object.keys(process.env)) {
  if (/^(MARGINALIA|CLAUDE|GIT_)/.test(name)) delete process.env[name]
}
