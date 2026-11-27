// Two ways to reach Netlify, chosen per operation:
//
//   cli()  goes through the pinned netlify CLI for anything without a secret in
//          the payload: create a project, link a repo / set build settings,
//          trigger a build, delete a project. The CLI owns authentication
//          (`netlify login` or NETLIFY_AUTH_TOKEN) and the API method names.
//
//   http() talks to the REST API directly, only for environment variables.
//          `netlify api <method> --data` passes the payload as a command-line
//          argument, which would put secrets in the process list where any
//          other session on this device can read them. For env vars the
//          payload *is* the secret, so it goes over HTTPS from this process.
//
// Parameter names come from the CLI's own source: createSiteInTeam takes
// { accountSlug, body }, updateSite takes { siteId, body: { repo } }, and the
// repo payload uses `base` for the base directory.

import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const API = 'https://api.netlify.com/api/v1';

export class NetlifyError extends Error {
  constructor(message, { status, body } = {}) {
    super(message);
    this.name = 'NetlifyError';
    this.status = status;
    this.body = body;
  }
}

function localBin() {
  const bin = join(repoRoot, 'node_modules', '.bin', 'netlify');
  return existsSync(bin) ? bin : 'netlify';
}

// The CLI stores the token it obtained at login. Newer versions write it to
// ~/.config/netlify/token; older ones nested it in config.json. Used only if the
// environment does not carry one, so that a human who has run `netlify login`
// does not have to mint a personal access token as well.
function storedToken() {
  const bare = join(homedir(), '.config', 'netlify', 'token');
  if (existsSync(bare)) {
    const token = readFileSync(bare, 'utf8').trim();
    if (token.length > 20) return token;
  }

  const config = join(homedir(), '.config', 'netlify', 'config.json');
  if (!existsSync(config)) return null;
  try {
    const parsed = JSON.parse(readFileSync(config, 'utf8'));
    const userId = parsed.userId;
    const user = userId ? parsed.users?.[userId] : Object.values(parsed.users ?? {})[0];
    return user?.auth?.token ?? null;
  } catch {
    return null;
  }
}

export function resolveToken() {
  return process.env.NETLIFY_AUTH_TOKEN || process.env.NETLIFY_API_TOKEN || storedToken();
}

export const ENV_CONTEXTS = ['production', 'deploy-preview', 'branch-deploy', 'dev'];

export class NetlifyClient {
  constructor({ dryRun = false, log = console.log } = {}) {
    this.dryRun = dryRun;
    this.log = log;
    this.token = resolveToken();
  }

  // stdin is closed rather than piped: with no TTY, a CLI prompt would wait
  // forever instead of failing, which is exactly how an unattended or
  // agent-driven run hangs.
  async cli(args) {
    if (this.dryRun) {
      this.log(`  [dry-run] netlify ${args.join(' ')}`);
      return '';
    }
    return new Promise((resolve, reject) => {
      const child = spawn(localBin(), args, {
        cwd: repoRoot,
        // The CLI does not read ~/.config/netlify/token for `api` calls unless it
        // is told to; passing it in the environment keeps one credential path for
        // both the CLI and the HTTP calls below.
        env: {
          ...process.env,
          ...(this.token ? { NETLIFY_AUTH_TOKEN: this.token } : {}),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => { stdout += chunk; });
      child.stderr.on('data', (chunk) => { stderr += chunk; });
      child.on('error', (error) => reject(new NetlifyError(error.message)));
      child.on('close', (code) => {
        if (code === 0) {
          resolve(stdout);
          return;
        }
        reject(
          new NetlifyError(
            `netlify ${args.slice(0, 2).join(' ')} failed\n${stderr.trim() || stdout.trim()}`,
          ),
        );
      });
    });
  }

  async api(method, params = {}) {
    const stdout = await this.cli(['api', method, '--data', JSON.stringify(params)]);
    if (this.dryRun) return null;
    const text = stdout.trim();
    if (text === '') return null;
    try {
      return JSON.parse(text);
    } catch {
      // deleteSite and friends print a sentence rather than JSON on success.
      return { ok: true, raw: text };
    }
  }

  // `netlify status` reports "not logged in" when only ~/.config/netlify/token
  // exists, so ask the API instead of reading a sentence.
  async status() {
    try {
      const accounts = await this.accounts();
      return Array.isArray(accounts) && accounts.length > 0;
    } catch {
      return false;
    }
  }

  async accounts() {
    return (await this.api('listAccountsForUser', {})) ?? [];
  }

  async sites() {
    return (await this.api('listSites', {})) ?? [];
  }

  async site(siteId) {
    return this.api('getSite', { siteId });
  }

  async createSite({ accountSlug, name }) {
    return this.api('createSiteInTeam', { accountSlug, body: { name } });
  }

  async linkRepo({ siteId, repo }) {
    return this.api('updateSite', { siteId, body: { repo } });
  }

  async build(siteId) {
    return this.api('createSiteBuild', { siteId });
  }

  async deleteSite(siteId) {
    return this.api('deleteSite', { site_id: siteId });
  }

  async http(path, { method = 'GET', body } = {}) {
    if (this.dryRun) {
      this.log(`  [dry-run] ${method} ${path}`);
      return null;
    }
    if (!this.token) {
      throw new NetlifyError(
        'no Netlify token: run `netlify login`, or export NETLIFY_AUTH_TOKEN',
      );
    }
    const response = await fetch(`${API}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    const parsed = text ? JSON.parse(text) : null;
    if (!response.ok) {
      throw new NetlifyError(`${method} ${path} -> ${response.status}`, {
        status: response.status,
        body: parsed,
      });
    }
    return parsed;
  }

  async envVars(site) {
    return (await this.http(`/accounts/${site.account_id}/env?site_id=${site.id}`)) ?? [];
  }

  // Sets one variable. Secrets need explicit contexts and scopes: Netlify rejects
  // `context: all` for them ("Secrets are not allowed to have 'All contexts'"),
  // and rejects the post_processing scope ("not allowed to run in
  // post_processing"). Both were 422s that only appeared mid-apply.
  async setEnv(site, options) {
    const existing = await this.envVars(site);
    const { key } = options;
    const entry = envEntry(options);
    if (existing.some((item) => item.key === key)) {
      return this.http(`/accounts/${site.account_id}/env/${encodeURIComponent(key)}?site_id=${site.id}`, {
        method: 'PUT',
        body: entry,
      });
    }
    return this.http(`/accounts/${site.account_id}/env?site_id=${site.id}`, {
      method: 'POST',
      body: [entry],
    });
  }
}

// The payload Netlify accepts, built once and tested without the network.
export function envEntry({ key, value, secret = false }) {
  if (!secret) return { key, values: [{ value, context: 'all' }] };
  return {
    key,
    values: ENV_CONTEXTS.map((context) => ({ value, context })),
    is_secret: true,
    scopes: ['builds', 'functions', 'runtime'],
  };
}

export { repoRoot, localBin as netlifyBin };
