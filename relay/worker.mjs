// Cloudflare Worker adapter for the Vela relay core.
// Deploy with secrets RELAY_KEY and VELA_SESSION_COOKIE (see relay/README.md).

import { createRelay } from './core.mjs';

export default {
  async fetch(request, env) {
    return createRelay(env || {}).fetch(request);
  },
};
