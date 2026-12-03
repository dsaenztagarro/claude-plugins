// The bundle's entry: the Workflow runtime's globals handed to the leg runner.
import { run } from './drive-legs.mts';
import type { Runtime } from './runtime.mts';

declare const agent: Runtime['agent'];
declare const parallel: Runtime['parallel'];
declare const log: Runtime['log'];
declare const args: unknown;
declare let __result: unknown;

__result = await run(args, { agent, parallel, log });
