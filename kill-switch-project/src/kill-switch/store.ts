import { KillSwitchManager } from './manager';
import { KillSwitchStatus } from './types';

export class KillSwitchStore {
    private static instance: KillSwitchStore;
    private readonly manager = new KillSwitchManager();

    private constructor() {}

    public static getInstance(): KillSwitchStore {
        if (!KillSwitchStore.instance) KillSwitchStore.instance = new KillSwitchStore();
        return KillSwitchStore.instance;
    }

    public getStatus(): KillSwitchStatus { return this.manager.getStatus(); }

    public refreshStatus(): void { this.manager.isActive(); }
}
