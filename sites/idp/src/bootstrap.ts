import { getStore } from '@netlify/blobs'
import type { Store } from './store.js'
import type { OrcidClientLike } from './orcidOIDC.js'
import { buildOrcidClient } from './orcidOIDC.js'
import type { OrcidPublicApi } from './orcidPublicApi.js'
import { buildOrcidPublicApi } from './orcidPublicApi.js'
import { NetlifyBlobsStore, type BlobsFactory } from './store.blobs.js'
import { createClientIdDocFetcher, type ClientIdDocFetcher } from './handlers/clientIdDoc.js'
import { issuer as idpIssuer, orcidIssuer, orcidClientId, orcidClientSecret, orcidRedirectUri } from './config.js'

export interface BootstrapOptions {
  issuer: string
  orcidIssuer: string
  orcidClientId: string
  orcidClientSecret: string
  orcidRedirectUri: string
  store: Store
  clientIdDocFetcher?: ClientIdDocFetcher
  orcidClientFactory?: typeof buildOrcidClient
  orcidPublicApiFactory?: typeof buildOrcidPublicApi
}

export interface Bootstrap {
  store: Store
  clientIdDocFetcher: ClientIdDocFetcher
  getOrcidClient(): Promise<OrcidClientLike>
  orcidPublicApi: OrcidPublicApi
}

export function createBootstrap(opts: BootstrapOptions): Bootstrap {
  const factory = opts.orcidClientFactory ?? buildOrcidClient
  const publicApiFactory = opts.orcidPublicApiFactory ?? buildOrcidPublicApi
  const initializer = factory({
    issuerUrl: opts.orcidIssuer,
    clientId: opts.orcidClientId,
    clientSecret: opts.orcidClientSecret,
    redirectUri: opts.orcidRedirectUri,
  })
  const orcidPublicApi = publicApiFactory({
    issuerUrl: opts.orcidIssuer,
    clientId: opts.orcidClientId,
    clientSecret: opts.orcidClientSecret,
  })
  const ttlSeconds = Number(process.env.CLIENT_ID_DOC_TTL_SECONDS ?? '3600')
  const fetcher = opts.clientIdDocFetcher ?? createClientIdDocFetcher({
    store: opts.store,
    ttlSeconds,
  })
  let memo: Promise<OrcidClientLike> | undefined
  return {
    store: opts.store,
    clientIdDocFetcher: fetcher,
    getOrcidClient: async () => {
      if (!memo) memo = Promise.resolve(initializer())
      return memo
    },
    orcidPublicApi,
  }
}

export const STORE_NAME = 'orcid-idp'

export const __testing = {
  resetForTest(): void {
    singleton = null
    orcidFactoryOverride = undefined
    publicApiFactoryOverride = undefined
  },
  setOrcidFactoryForTest(factory: typeof buildOrcidClient): void {
    orcidFactoryOverride = factory
  },
  setOrcidPublicApiFactoryForTest(factory: typeof buildOrcidPublicApi): void {
    publicApiFactoryOverride = factory
  },
}

let singleton: Bootstrap | null = null
let orcidFactoryOverride: typeof buildOrcidClient | undefined
let publicApiFactoryOverride: typeof buildOrcidPublicApi | undefined

export function createDefaultStore(): Store {
  return new NetlifyBlobsStore(getStore as unknown as BlobsFactory)
}

export function bootstrap(): Bootstrap {
  if (singleton) return singleton
  const store: Store = createDefaultStore()

  singleton = createBootstrap({
    issuer: idpIssuer,
    orcidIssuer,
    orcidClientId,
    orcidClientSecret,
    orcidRedirectUri,
    store,
    orcidClientFactory: orcidFactoryOverride,
    orcidPublicApiFactory: publicApiFactoryOverride,
  })
  return singleton
}
