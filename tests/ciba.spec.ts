// SPDX-FileCopyrightText: Copyright Logically Magic Inc. <hello@logicallymagic.com>
// SPDX-License-Identifier: Apache-2.0

// tests/ciba.spec.ts - FAPI CIBA ID1 plans (poll + ping).
//
// Variant axes (the suite's FAPICIBAID1TestPlan): fapi_ciba_profile
// (plain_fapi), client_auth_type (private_key_jwt), ciba_mode
// (poll | ping), client_registration (static_client). The seed
// registers cert-ciba with `private_key_jwt` + its own RSA-PS256 jwks
// under the fapi_ciba posture (PAR off, iss on) and publishes the
// private jwks to seed-out. PS256 (not EC/ES256): the suite's two
// RS256-negative modules gate on keys[0].alg == 'PS256' of the plan's
// client.jwks and RUN that negative against a real RSA key - an EC key
// makes them SKIP (violating the 9a.10 no-skip rule). The server side
// verifies PS256 (§9a.16 (i)) and rejects the relabeled RS256 attempt.

import { test, expect } from '@playwright/test';
import { SuiteApi, standardBrowserAutomation, browserAutomationFor, type SuiteTestConfig } from '../fixtures/suite.js';
import { runModule, planResults, ACCEPTABLE } from '../fixtures/runner.js';
import {certDiscoveryUrl, certAuthHost, suiteCallback, suiteCibaNotification, CONFORMANCE_ALIAS, resultsDir, seedOutPath, certUser } from '../fixtures/env.js';
import { logStep, stepLog } from '../fixtures/log.js';
import { writeFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

let suiteApi: SuiteApi;
const planIds: string[] = [];

const baseConfig = {
  alias: CONFORMANCE_ALIAS,
 description: 'Sentin8 auth certification run - FAPI CIBA ID1 ',
  server: { discoveryUrl: certDiscoveryUrl() },
  resource: {
    resourceUrl: `${certAuthHost().replace(/\/$/, '')}/oauth/userinfo`,
  },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type CibaClient = any;
// The per-cell CIBA client reader: the private_key_jwt cells read the
// jwks clients (client_id(ciba) + private_jwks(ciba)); the mtls cells
// read the self-signed cert clients (client_id(ciba-mtls-main) + the
// ciba_mtls_* sections, OIDF-ALL-1).
function seededCibaClients(authType: 'private_key_jwt' | 'mtls' = 'private_key_jwt'): { client: CibaClient; client2: CibaClient; mtls?: { cert: string; key: string; ca?: string }; mtls2?: { cert: string; key: string; ca?: string } } | null {
  const seedOut = process.env.OIDF_SEED_OUT ?? seedOutPath();
  if (!existsSync(seedOut)) return null;
  const text = readFileSync(seedOut, 'utf8');
  if (authType === 'mtls') {
    const cid = text.match(/client_id\(ciba-mtls-main\)=([a-f0-9]+)/)?.[1];
    const cid2 = text.match(/client_id\(ciba-mtls-second\)=([a-f0-9]+)/)?.[1];
    const jwksLine = text.match(/private_jwks\(ciba-mtls-main\)=(\{.*\})/)?.[1];
    const jwks2Line = text.match(/private_jwks\(ciba-mtls-second\)=(\{.*\})/)?.[1];
    const certB64 = text.match(/ciba_mtls_cert_der_b64\(main\)=([A-Za-z0-9+\/=]+)/)?.[1];
    const certB642 = text.match(/ciba_mtls_cert_der_b64\(second\)=([A-Za-z0-9+\/=]+)/)?.[1];
    const keyPem = text.match(/ciba_mtls_key_pem\(main\)=([\s\S]*?)-----END PRIVATE KEY-----/)?.[1];
    const keyPem2 = text.match(/ciba_mtls_key_pem\(second\)=([\s\S]*?)-----END PRIVATE KEY-----/)?.[1];
    if (!cid || !cid2 || !jwksLine || !jwks2Line || !certB64 || !certB642 || !keyPem || !keyPem2) return null;
    let jwks: unknown = null;
    let jwks2: unknown = null;
    try {
      jwks = JSON.parse(jwksLine);
      jwks2 = JSON.parse(jwks2Line);
    } catch {
      return null;
    }
    const keyB64 = keyPem.replace(/-----(BEGIN|END) [A-Z ]+-----/g, '').replace(/\s+/g, '');
    const keyB642 = keyPem2.replace(/-----(BEGIN|END) [A-Z ]+-----/g, '').replace(/\s+/g, '');
    const caPem = readFileSync(process.env.SENTIN8_TLS_CA_PEM!
      ?? join(process.env.SENTIN8_STATE_DIR ?? join(homedir(), '.sentin8'), 'secrets', 'acme-ca', 'root-ca.crt'), 'utf8');
    const mk = (id: string, keys: unknown): CibaClient => ({
      client_id: id,
      client_auth_type: 'mtls',
      token_endpoint_auth_method: 'self_signed_tls_client_auth',
      scope: 'openid profile email phone address offline_access',
      redirect_uri: suiteCallback(),
      notification_endpoint: suiteCibaNotification(),
      hint_type: 'login_hint',
      hint_value: certUser().email,
      // CIBA-7.1: the suite's FAPICIBAAddAcrValuesToAuthorizationEndpointRequest
      // reads client.acr_value and validates it against the discovery
      // document's acr_values_supported (the OP advertises
      // urn:certification:idp:aal1 - auth DESIGN 9a.30/A2).
      acr_value: 'urn:certification:idp:aal1',
      jwks: { keys: [keys] },
    });
    return {
      client: mk(cid, jwks),
      client2: mk(cid2, jwks2),
      mtls: { cert: certB64, key: keyB64, ca: caPem },
      mtls2: { cert: certB642, key: keyB642, ca: caPem },
    };
  }
  const cid = text.match(/client_id\(ciba\)=([a-f0-9]+)/)?.[1];
  const cid2 = text.match(/client_id\(ciba2\)=([a-f0-9]+)/)?.[1];
  const jwksLine = text.match(/private_jwks\(ciba\)=(\{.*\})/)?.[1];
  const jwks2Line = text.match(/private_jwks\(ciba2\)=(\{.*\})/)?.[1];
  if (!cid || !jwksLine) return null;
  let jwks: unknown = null;
  let jwks2: unknown = null;
  try {
    jwks = JSON.parse(jwksLine);
    jwks2 = jwks2Line ? JSON.parse(jwks2Line) : jwks;
  } catch {
    return null;
  }
  const mk = (id: string, keys: unknown): CibaClient => ({
    client_id: id,
    client_auth_type: 'private_key_jwt',
    token_endpoint_auth_method: 'private_key_jwt',
    scope: 'openid profile email phone address offline_access',
    redirect_uri: suiteCallback(),
    notification_endpoint: suiteCibaNotification(),
    // CIBA's authentication-device hint: the suite builds the
    // consumption URL from (hint_type, login_hint) - our rig
    // authenticates the certification user by EMAIL.
    hint_type: 'login_hint',
    hint_value: certUser().email,
    // CIBA-7.1: the suite's FAPICIBAAddAcrValues reads client.acr_value
    // (validated against discovery's acr_values_supported).
    acr_value: 'urn:certification:idp:aal1',
    jwks: { keys: [keys] },
  });
  // TWO DISTINCT clients: the suite's second-configuration family
  // (signed-by-other-client / bad-iss) requires client2 != client1 -
  // ids AND signing keys.
  return { client: mk(cid, jwks), client2: mk(cid2 ?? cid, jwks2 ?? jwks) };
}

const BASE_VARIANT = {
  fapi_ciba_profile: 'plain_fapi',
  client_registration: 'static_client',
};
// The FULL 4-cell catalog matrix (OIDF-ALL-1): ciba_mode (poll|ping) x
// client_auth_type (private_key_jwt|mtls).
const CELLS = [
  { ...BASE_VARIANT, client_auth_type: 'private_key_jwt', ciba_mode: 'poll' },
  { ...BASE_VARIANT, client_auth_type: 'private_key_jwt', ciba_mode: 'ping' },
  { ...BASE_VARIANT, client_auth_type: 'mtls', ciba_mode: 'poll' },
  { ...BASE_VARIANT, client_auth_type: 'mtls', ciba_mode: 'ping' },
];


// The RESOURCE-server hop calls the RS over mTLS - every CIBA module
// needs `mtls.cert|key|ca` (+ mtls2) in the plan config (the seeded
// fapi2-mtls client certs, DESIGN 9a.12).
function seededFapiTlsSections(): { mtls?: { cert: string; key: string; ca?: string }; mtls2?: { cert: string; key: string; ca?: string } } {
  const seedOut = process.env.OIDF_SEED_OUT ?? seedOutPath();
  if (!existsSync(seedOut)) return {};
  const text = readFileSync(seedOut, 'utf8');
  const certB64 = text.match(/mtls_cert_der_b64\(main\)=([A-Za-z0-9+\/=]+)/)?.[1];
  const certB642 = text.match(/mtls_cert_der_b64\(second\)=([A-Za-z0-9+\/=]+)/)?.[1];
  const keyPem = text.match(/mtls_key_pem\(main\)=([\s\S]*?)-----END PRIVATE KEY-----/)?.[1];
  const keyPem2 = text.match(/mtls_key_pem\(second\)=([\s\S]*?)-----END PRIVATE KEY-----/)?.[1];
  if (!certB64 || !certB642 || !keyPem || !keyPem2) return {};
  const keyB64 = keyPem.replace(/-----(BEGIN|END) [A-Z ]+-----/g, '').replace(/\s+/g, '');
  const keyB642 = keyPem2.replace(/-----(BEGIN|END) [A-Z ]+-----/g, '').replace(/\s+/g, '');
  const caPem = readFileSync(process.env.SENTIN8_TLS_CA_PEM!
    ?? join(process.env.SENTIN8_STATE_DIR ?? join(homedir(), '.sentin8'), 'secrets', 'acme-ca', 'root-ca.crt'), 'utf8');
  return {
    mtls: { cert: certB64, key: keyB64, ca: caPem },
    mtls2: { cert: certB642, key: keyB642, ca: caPem },
  };
}

test.beforeAll(async ({ browser }) => {
  await SuiteApi.waitAuthReady();
  suiteApi = new SuiteApi();
});

test('FAPI CIBA ID1 - run every module to terminal', async ({ browser }) => {
  test.setTimeout(7_200_000);
  const onlyList = (process.env.OIDF_MODULES ?? '')
    .split(',').map((x) => x.trim()).filter(Boolean);
  const failures: string[] = [];
  for (const v of CELLS) {
    const cellClients = seededCibaClients(v.client_auth_type as 'private_key_jwt' | 'mtls');
    if (!cellClients) {
      failures.push(`seeded CIBA client missing for cell ${v.client_auth_type}/${v.ciba_mode} - re-run the seed with CONFORMANCE_PROFILE=fapi_ciba`);
      continue;
    }
    {
      const tls = seededFapiTlsSections();
      const plan = await suiteApi.createPlan(
        'fapi-ciba-id1-test-plan',
        { ...baseConfig, ...cellClients, ...tls } as SuiteTestConfig,
        v,
      );
      planIds.push(plan.id);
      logStep(`VARIANT ${v.client_auth_type}/${v.ciba_mode} -> plan ${plan.id} (${plan.modules.length} modules)`);
      for (const m of (await suiteApi.getPlan(plan.id)).modules) {
        if (onlyList.length > 0 && !onlyList.includes(m.testModule)) {
          logStep(`SKIP-ONLY ${m.testModule}`);
          continue;
        }
        if (m.result) {
          logStep(`SKIP ${m.testModule} (already ${m.result})`);
          continue;
        }
        const tls = seededFapiTlsSections();
        const run = await runModule(suiteApi, browser, plan.id, m.testModule,
          { ...baseConfig, ...cellClients, ...tls, browser: browserAutomationFor(m.testModule) } as SuiteTestConfig,
          /expired|auth-req-id/i.test(m.testModule) ? 960_000 : undefined);
        // Export the module log BEFORE the assertions - a FAILED module
        // still exports its log (the diagnosis surface).
        {
          const out = join(resultsDir(), 'logs');
          mkdirSync(out, { recursive: true });
          writeFileSync(join(out, `ciba-${v.client_auth_type}-${v.ciba_mode}-${m.testModule}.json`), JSON.stringify(run.log));
        }
        expect(run.status, `${m.testModule} must finish (not INTERRUPTED)`).toBe('FINISHED');
        const result = String(run.result);
        const skipMsg = (run.log ?? [])
          .filter((e: { result?: string; msg?: string }) => e.result === 'SKIPPED')
          .map((e: { msg?: string }) => e.msg ?? '')
          .join(' | ');
        if (result === 'SKIPPED') {
          // The client key is RSA-PS256 (the seed's ciba keygen) - the
          // suite's RS256 negatives RUN; any skip is unexpected coverage
          // loss (the 9a.10 no-skip rule).
          failures.push(`[SKIP-unexpected] ${m.testModule}: ${skipMsg}`);
        } else {
          expect(result, `${m.testModule} must not fail/skip`).not.toMatch(/FAILED|SKIPPED|INTERRUPTED/);
        }
        if (run.warnings.length > 0) {
          failures.push(`[${v.client_auth_type}/${v.ciba_mode}] ${m.testModule}: ${run.warnings.join(' | ')}`);
        }
      }
      writeFileSync(join(resultsDir(), 'ciba-poll-plan.txt'), planIds.join('\n'));
    }
  }
  expect(failures, `warning-zero violations:\n${failures.join('\n')}`).toEqual([]);
});

test('plan-level results are all acceptable', async () => {
  test.skip(!!(process.env.OIDF_MODULES ?? '').trim(), 'singles run - plan gate skipped');
  const failures: string[] = [];
  for (const planId of planIds) {
    const results = await planResults(suiteApi, planId);
    // The PS256 client key makes the RS256 negatives RUN - no skip
    // sanction remains (the 9a.10 no-skip rule).
    const bad = [...results.entries()]
      .filter(([m, r]) => r && !ACCEPTABLE.has(r));
    for (const [m, r] of bad) failures.push(`${m}: ${r}`);
  }
  expect(failures, `plan results failed:\n${failures.join('\n')}`).toEqual([]);
});
