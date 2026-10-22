import { mock } from 'bun:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Unit tests use the same host-owned SDK as the real-server feature journeys.
const sdk = { ...await import(pathToFileURL(join(process.env.GEODE_CHECKOUT!, 'dist/sdk/server.js')).href) };
mock.module('@geode/shard-sdk/server', () => sdk);
