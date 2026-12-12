import express, { NextFunction, Request, Response } from 'express';
import { KillSwitchManager } from './kill-switch/manager';

export const app = express();
export const killSwitchManager = new KillSwitchManager();

app.use((_req: Request, res: Response, next: NextFunction) => {
    if (killSwitchManager.isActive()) {
        return res.status(503).send('Service is temporarily unavailable due to Kill-Switch activation.');
    }
    return next();
});

app.get('/', (_req: Request, res: Response) => {
    res.send('Welcome to the Kill-Switch Project!');
});

export function startServer(): void {
    const port = Number(process.env.PORT || 3000);
    const host = process.env.HOST || '0.0.0.0';
    app.listen(port, host, () => {
        console.log(`Server is running on http://${host}:${port}`);
    });
}
