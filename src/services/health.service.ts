import healthModel from '../models/health.model.js';

const DB_TIMEOUT_MS = 3000;

// True if the database answers in time. The error is not logged: it could contain the connection host.
const isDatabaseUp = async (): Promise<boolean> => {
    let timer: NodeJS.Timeout | undefined;
    try {
        const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("timeout")), DB_TIMEOUT_MS);
        });
        await Promise.race([healthModel.ping(), timeout]);
        return true;
    } catch {
        console.error("[health]: database check failed");
        return false;
    } finally {
        clearTimeout(timer);
    }
}

export default { isDatabaseUp };
