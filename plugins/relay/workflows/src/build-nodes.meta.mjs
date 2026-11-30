export const meta = {
  name: 'build-nodes',
  description: 'One leg of a relay run, in the order the record names: the plan; implement, the gate and the checks; or the fix rounds',
  whenToUse: 'Started by the relay build skill with exactly the arguments `run-record.mts args <key>` prints; never on its own',
  phases: [
    { title: 'Plan' },
    { title: 'Implement' },
    { title: 'Gate' },
    { title: 'Check' },
    { title: 'Verify' },
    { title: 'Fix' },
  ],
}
