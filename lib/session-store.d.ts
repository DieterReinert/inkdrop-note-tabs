import type { PersistedSession } from './types.js';
type ErrorReporter = (title: string, error: unknown) => void;
export declare class SessionStore {
    private readonly onError;
    private filePath;
    private pendingSession;
    private saveTimer;
    private writeChain;
    private lastSerialized;
    constructor(onError: ErrorReporter);
    load(): Promise<PersistedSession | null>;
    scheduleSave(session: PersistedSession): void;
    flush(): Promise<void>;
    dispose(): Promise<void>;
}
export {};
