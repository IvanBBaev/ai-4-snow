// Imported by every test file that runs eval drivers (CHORE-008). Those end processes that are already on their way out: the
// person's process once it has answered (eval/lib/person.mjs), a call left over when its harness exits (eval/drivers/process.mjs).
// Under `npm run test:coverage` such a process is writing its coverage file just then, a kill leaves the file empty or cut
// short, and Node drops the coverage of the whole run for one file it cannot read. So the processes these files start write no
// coverage. The test process's own is written all the same: Node read the variable when it started.
delete process.env.NODE_V8_COVERAGE;
