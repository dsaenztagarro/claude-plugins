// The bundle's entry: the Workflow runtime's globals handed to one start of the drive's flow.
import { startDrive } from './drive-flow.mts';
import type { Runtime } from './runtime.mts';

declare const agent: Runtime['agent'];
declare const parallel: Runtime['parallel'];
declare const log: Runtime['log'];
declare const args: unknown;
declare let __result: unknown;

__result = await startDrive(args, { agent, parallel, log });
