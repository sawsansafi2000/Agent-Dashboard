import { readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { KillSwitchStatus } from './types';

export class KillSwitchManager {
    private status: KillSwitchStatus;

    constructor(private readonly statusFilePath = path.resolve(process.cwd(), 'STOP.txt')) {
        this.status = this.readStatus();
    }

    public getStatus(): KillSwitchStatus { return this.status; }

    public isActive(): boolean {
        this.status = this.readStatus();
        return this.status === 'ACTIVE';
    }

    public checkStatus(): boolean {
        const active = this.isActive();
        if (active) this.executeStopProcedures();
        return active;
    }

    public updateStatus(status: KillSwitchStatus): void { this.setStatus(status); }

    public setStatus(status: KillSwitchStatus): void {
        this.status = status;
        writeFileSync(this.statusFilePath, `Status: ${status}\n`, 'utf8');
    }

    public executeStopProcedures(): void {
        console.warn('Kill-Switch is active; new work must be stopped safely.');
    }

    private readStatus(): KillSwitchStatus {
        try {
            const value = readFileSync(this.statusFilePath, 'utf8').trim().toUpperCase();
            return value === 'ACTIVE' || value === 'STATUS: ACTIVE' ? 'ACTIVE' : 'INACTIVE';
        } catch {
            return 'INACTIVE';
        }
    }
}
