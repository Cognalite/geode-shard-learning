import { plugin } from 'bun';
import { join } from 'node:path';

// Unit tests use the same host-owned SDK as the real-server feature journeys.
plugin({
  name: 'geode-sdk',
  setup(build) {
    build.onResolve({ filter: /^@geode\/shard-sdk\/server$/ }, () => ({
      path: join(process.env.GEODE_CHECKOUT!, 'dist/sdk/server.js'),
    }));
  },
});
