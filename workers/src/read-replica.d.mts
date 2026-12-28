// Type declarations for src/read-replica.mjs (D1 read-replica sessions).
import type { Env } from './env.ts';
export declare function readReplicaEnabled(env: unknown): boolean;
export declare function sessionDb<T>(binding: T): T;
export declare function replicaEnv(env: Env, enabled: boolean): Env;
