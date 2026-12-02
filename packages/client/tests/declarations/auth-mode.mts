import {
  type BearerCredentials,
  createPublicClient,
  createSecureClient,
  type Signer,
} from '@polymarket/client';

declare const signer: Signer;
declare const wallet: string;
const cookie = createPublicClient({ authMode: 'cookie' });
const signedIn: Promise<null> = cookie.login({ signer });
// @ts-expect-error Standalone login is only part of the cookie-mode client.
createPublicClient().login({ signer });
// @ts-expect-error Explicit bearer mode has the same surface as the default.
createPublicClient({ authMode: 'bearer' }).login({ signer });
const browser = await createSecureClient({ authMode: 'cookie', signer });
const boundCookie: null = await browser.bindCredentials({ wallet });
const bearer = await createSecureClient({ signer });
const boundBearer: BearerCredentials = await bearer.bindCredentials({ wallet });
void [signedIn, boundCookie, boundBearer];
