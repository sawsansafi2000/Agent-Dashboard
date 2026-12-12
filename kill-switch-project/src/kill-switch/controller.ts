import { KillSwitchManager } from './manager';

const manager = new KillSwitchManager();

export function checkKillSwitchStatus(): boolean { return manager.isActive(); }

export function stopProcesses(): void { manager.executeStopProcedures(); }
