import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const storage = () => { const values = new Map(); return { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, String(value)), removeItem: key => values.delete(key) }; };
const element = () => ({ textContent: '', children: [], hidden: true, disabled: false, style: { removeProperty() {} }, classList: { contains: () => false }, setAttribute() {}, removeAttribute() {}, appendChild(child) { this.children.push(child); }, replaceChildren() { this.children = []; }, addEventListener(type, callback) { this[type] = callback; }, remove() {}, isConnected: false });
const status = element(), list = element(), connect = element();
const oid = '11111111-1111-1111-1111-111111111111';
const account = { homeAccountId: 'fictional-account', username: 'staff@example.test', tenantId: 'fictional-tenant', idTokenClaims: { oid } };
const redirects = [], graphRequests = [];
class PublicClientApplication {
  async initialize() {}
  async handleRedirectPromise() { return { account, idToken: 'fictional-id' }; }
  setActiveAccount() {}
  async acquireTokenSilent() { const error = new Error('interaction required'); error.errorCode = 'interaction_required'; throw error; }
  async acquireTokenRedirect(request) { redirects.push(request); return { accessToken: 'fictional-graph-token' }; }
}
const document = { querySelector: () => null, querySelectorAll: () => [], getElementById: id => ({ 'account-signins-status': status, 'account-signins': list, 'account-signins-connect': connect })[id] || null, createElement: element, body: element(), head: { appendChild(script) { script.onload(); } }, documentElement: { dataset: {}, classList: { contains: () => false } }, dispatchEvent() {} };
const sessionStorage = storage(), localStorage = storage();
const window = { GMT_APP_CONFIG: { entraSpaAuth: { enabled: true, tenantId: 'fictional-tenant', clientId: 'fictional-client', redirectPath: '/portal/' } }, msal: { PublicClientApplication }, location: { origin: 'https://portal.example.test', pathname: '/portal/account.html', search: '', hash: '', href: 'https://portal.example.test/portal/account.html' }, addEventListener() {}, requestAnimationFrame: callback => callback() };
const fetch = async (url, options) => { graphRequests.push({ url, options }); return { ok: true, json: async () => ({ value: [{ userId: oid, appDisplayName: 'Own sign-in', createdDateTime: '2026-12-30T12:00:00Z', status: { errorCode: 0 } }, { userId: '22222222-2222-2222-2222-222222222222', appDisplayName: 'Other user' }] }) }; };
const context = vm.createContext({ window, document, sessionStorage, localStorage, URL, URLSearchParams, Promise, Date, Intl, fetch, CustomEvent: class {} });
vm.runInContext(readFileSync(new URL('../portal/auth.js', import.meta.url), 'utf8'), context);
await window.GMT_PORTAL_PROFILE_READY;
vm.runInContext(readFileSync(new URL('../portal/account-signins.js', import.meta.url), 'utf8'), context);
await new Promise(resolve => setImmediate(resolve));
assert.equal(connect.hidden, false, 'silent failure exposes a user-initiated connection');
assert.equal(redirects.length, 0, 'loading the account page must not start an interactive redirect');
assert.equal(graphRequests.length, 0, 'no Graph request is sent without an access token');
await connect.click();
assert.equal(redirects.length, 1);
assert.deepEqual(Array.from(redirects[0].scopes), ['https://graph.microsoft.com/AuditLog.Read.All']);
assert.equal(redirects[0].prompt, undefined, 'do not force consent when the grant already exists');
assert.equal(sessionStorage.getItem('gmt.portal.postSignInPath'), '/portal/account.html');
assert.equal(graphRequests.length, 1);
assert.equal(list.children.length, 1, 'only the signed-in user’s event is rendered');
assert.match(list.children[0].textContent, /Own sign-in/);
assert.equal(connect.hidden, true);
console.log('Account sign-in recovery through portal authentication: PASS');
