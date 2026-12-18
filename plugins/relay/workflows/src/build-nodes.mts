// The bundle's entry: the Workflow runtime's globals handed to one start of the run's flow.
import type { Runtime } from './runtime.mts';
import { start } from './start.mts';

declare const agent: Runtime['agent'];
declare const parallel: Runtime['parallel'];
declare const log: Runtime['log'];
declare const args: unknown;
declare let __result: unknown;

__result = await start(args, { agent, parallel, log });
