export const meta = {
  name: 'build-nodes',
  description: 'A flow run from the top over the answers it holds: the plan, the implementation, the gate, the checks and the fix rounds, asking only the steps with no answer',
  whenToUse: 'Started by the flow build skill with the arguments `run-record.mts args <key>` prints; never on its own',
  phases: [
    { title: 'Plan' },
    { title: 'Implement' },
    { title: 'Gate' },
    { title: 'Check' },
    { title: 'Verify' },
    { title: 'Fix' },
  ],
}
