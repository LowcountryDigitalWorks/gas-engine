import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { issueAuthenticatedPrincipal } from '../../src/authentication/principal.js';
import { describeCollectionProgress } from '../../src/service/capability-registry.js';
import { createCollectionProgressService } from '../../src/service/collection-progress.js';
import { createCollectionProgressHandler } from '../../src/service/http.js';
import { createCollectionProgressMcpHandler } from '../../src/service/mcp.js';
import { canonicalJson } from '../../src/lib/canonical-json.js';
import { alpha, beta, batch, partedBatches, repository, sourceContext } from '../persistence/helpers.js';
import { synthetic } from './helpers.js';

const endpoint = 'https://synthetic.invalid/mcp';
const credential = synthetic.alphaCredential;
const headers = { Authorization: 'Bearer ' + credential, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
const descriptor = describeCollectionProgress();
function selector(value = batch()) {
  const { scope, providerId, providerConnectionId } = sourceContext(value);
  return { collectionId: value.collection.id, siteId: scope.siteId, siteScopeRevisionId: scope.siteScopeRevisionId, providerId, providerConnectionId };
}
function identity(granted = true) {
  return issueAuthenticatedPrincipal({ principalId: 'mcp-synthetic', tenantId: 'tenant-alpha', grants: [], readGrants: granted ? [sourceContext(batch())] : [] });
}
function request(method: string, params?: unknown, init?: RequestInit) {
  return new Request(endpoint, { method: 'POST', headers: {...headers, 'MCP-Protocol-Version':'2026-07-28', 'MCP-Method':method, ...(method==='tools/call'?{'MCP-Name':descriptor.mcp.name}:{})}, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...(params as Record<string,unknown> | undefined), _meta: { 'io.modelcontextprotocol/protocolVersion':'2026-07-28', 'io.modelcontextprotocol/clientInfo':{name:'proof',version:'1'}, 'io.modelcontextprotocol/clientCapabilities':{} } } }), ...init });
}
function notificationRequest(method: string, init?: RequestInit) {
  return new Request(endpoint, { method: 'POST', headers: {...headers, 'MCP-Protocol-Version':'2026-07-28', 'MCP-Method':method}, body: JSON.stringify({ jsonrpc: '2.0', method, params: { _meta: { 'io.modelcontextprotocol/protocolVersion':'2026-07-28', 'io.modelcontextprotocol/clientInfo':{name:'proof',version:'1'}, 'io.modelcontextprotocol/clientCapabilities':{} } } }), ...init });
}

for (const version of ['2026-07-28'] as const) {
  test('official SDK ' + version + ' exact discovery, service/REST parity and revocation', async t => {
    const repo = await repository(t);
    const a = batch(), partial = partedBatches(2,1,'-mcp');
    await repo.persistCollection(alpha,a);
    await repo.persistCollection(alpha,partial[0]!);
    let granted = true, authCalls = 0;
    const auth = { async authenticate(token: string) { authCalls++; return token === credential ? identity(granted) : null; } };
    const service = createCollectionProgressService(repo);
    const handler = createCollectionProgressMcpHandler(auth,service,endpoint);
    const rest = createCollectionProgressHandler(auth,service);
    const client = new Client({ name:'proof',version:'1' }, { versionNegotiation:{mode:{pin:version}}, supportedProtocolVersions:[version] });
    const trace: string[] = [];
    const transport = new StreamableHTTPClientTransport(new URL(endpoint), { requestInit:{headers:{Authorization:headers.Authorization}}, fetch:async (input,init) => {
      const req = new Request(input,init);
      const res = await handler(req);
      trace.push(req.method + ':' + res.status);
      assert.equal(res.headers.get('Cache-Control'),'no-store');
      assert.equal(res.headers.get('mcp-session-id'),null);
      return res;
    } });
    try {
      await client.connect(transport);
      assert.equal(client.getNegotiatedProtocolVersion(),version);
      assert.equal(client.getProtocolEra(),'modern');
      const tools = await client.listTools();
      assert.equal(tools.tools.length,1);
      const tool = tools.tools[0]!;
      assert.equal(tool.name,descriptor.mcp.name);
      assert.equal(canonicalJson(tool.inputSchema),canonicalJson(descriptor.mcp.inputSchema));
      assert.equal(canonicalJson(tool.outputSchema),canonicalJson(descriptor.mcp.outputSchema));
      assert.equal(tool._meta?.['policyDigest'],descriptor.policyDigest);
      assert.equal(tool._meta?.['schemaDigest'],descriptor.schemaDigest);
      for (const item of [a,partial[0]!]) {
        const args = selector(item);
        const {collectionId,...query} = args;
        const url = 'https://synthetic.invalid/v1/evidence/collections/' + collectionId + '/progress?' + new URLSearchParams(query);
        const expected = await rest(new Request(url,{headers}));
        assert.equal(expected.status,200);
        const actual = await client.callTool({name:descriptor.mcp.name,arguments:args});
        assert.deepEqual(actual.structuredContent,await expected.json());
      }
      const missing = await client.callTool({name:descriptor.mcp.name,arguments:{...selector(),collectionId:'missing'}});
      const denied = await client.callTool({name:descriptor.mcp.name,arguments:{...selector(),siteId:'wrong'}});
      assert.equal(missing.isError,true);
      assert.deepEqual(missing.content,denied.content);
      const before = authCalls;
      granted = false;
      const revoked = await client.callTool({name:descriptor.mcp.name,arguments:selector()});
      assert.equal(revoked.isError,true);
      assert.deepEqual(revoked.content,missing.content);
      assert.ok(authCalls > before);
      assert.ok(trace.includes('POST:200'));
    } finally { await client.close(); }
  });
}

test('MCP boundary rejects malformed inputs, wrong origin, credentials and extra selectors before service', async () => {
  let calls = 0;
  const handler = createCollectionProgressMcpHandler({async authenticate(token){return token===credential?identity():null}}, {async getCollectionProgress(){calls++;throw new Error('private-details')}},endpoint);
  const valid = {name:descriptor.mcp.name,arguments:selector()};
  const cases: [Request,number][] = [
    [request('tools/call',valid,{headers:{...headers,Authorization:'Bearer wrong'}}),401],
    [request('tools/call',valid,{headers:{...headers,Origin:'https://wrong.invalid'}}),400],
    [request('tools/call',valid,{headers:{...headers,Host:'wrong.invalid'}}),400],
    [request('tools/call',valid,{headers:{...headers,'Content-Encoding':'gzip'}}),415],
    [request('tools/call',valid,{headers:{...headers,'Content-Length':'999999'}}),413],
    [request('tools/call',valid,{headers:{...headers,'mcp-session-id':'x'}}),400],
    [request('tools/call',{...valid,arguments:{...selector(),tenantId:'private-details'}}),400],
    [request('tools/call',{...valid,name:'private-details'}),400],
    [request('subscriptions/listen'),400],
    [request('tools/call',valid,{body:new Uint8Array([255])}),400],
    [request('tools/call',valid,{body:' '.repeat(49153)}),413],
    [request('tools/call',valid,{headers:{...headers,'mcp-protocol-version':'2099-01-01'}}),400],
    [request('tools/call',valid,{body:JSON.stringify({jsonrpc:'2.0',id:'private-details',method:'tools/call',params:valid})}),400],
    [new Request(endpoint,{headers}),405],
  ];
  for(const [req,status] of cases){
    const response=await handler(req);
    assert.equal(response.status,status);
    assert.equal(response.headers.get('Cache-Control'),'no-store');
    assert.doesNotMatch(await response.text(),/private-details/);
  }
  assert.equal(calls,0);
});

test('MCP invalid output and authentication faults are bounded and do not disclose details', async () => {
  const valid = {name:descriptor.mcp.name,arguments:selector()};
  const bad = createCollectionProgressMcpHandler({async authenticate(){return identity()}}, {async getCollectionProgress(){return {receivedCount:2,persistedSources:1,parts:2,partsPersisted:2,complete:true}}},endpoint);
  const response = await bad(request('tools/call',valid));
  assert.equal(response.status,200);
  const body = await response.text();
  assert.match(body,/internal_error/);
  assert.doesNotMatch(body,/persistedSources|receivedCount/);
  const thrown = createCollectionProgressMcpHandler({async authenticate(){throw new Error('private-details')}}, {async getCollectionProgress(){throw new Error('should-not-run')}},endpoint);
  const auth = await thrown(request('tools/call',valid));
  assert.equal(auth.status,500);
  assert.doesNotMatch(await auth.text(),/private-details/);
  const forged = createCollectionProgressMcpHandler({async authenticate(){return {...identity()}}}, {async getCollectionProgress(){throw new Error('should-not-run')}},endpoint);
  assert.equal((await forged(request('tools/call',valid))).status,500);
});

test('aborted request cannot return a successful result after the read completes', {timeout:3000}, async () => {
  let release!: () => void, started!: () => void;
  const blocked = new Promise<void>(r=>{release=r}), entered = new Promise<void>(r=>{started=r});
  const handler = createCollectionProgressMcpHandler({async authenticate(){return identity()}}, {async getCollectionProgress(){started();await blocked;return {receivedCount:1,persistedSources:1,parts:1,partsPersisted:1,complete:true}}},endpoint);
  const controller=new AbortController();
  const pending = handler(request('tools/call',{name:descriptor.mcp.name,arguments:selector()},{signal:controller.signal}));
  await entered;
  controller.abort();
  release();
  const response=await pending;
  assert.notEqual(response.status,200);
  assert.doesNotMatch(await response.text(),/receivedCount/);
});

test('late abort during pinned SDK cleanup suppresses both 200 and 202 responses', {timeout:5000}, async () => {
  const OriginalResponse = globalThis.Response;
  const handler = createCollectionProgressMcpHandler(
    { async authenticate() { return identity(); } },
    { async getCollectionProgress() { return { receivedCount: 1, persistedSources: 1, parts: 1, partsPersisted: 1, complete: true }; } },
    endpoint,
  );
  const valid = { name: descriptor.mcp.name, arguments: selector() };
  let events: string[] = [];
  let controller = new AbortController();
  let arm = false;
  class AbortOnCommitResponse extends OriginalResponse {
    constructor(body?: BodyInit | null, init?: ResponseInit) {
      super(body, init);
      const status = init?.status;
      const cacheControl = new Headers(init?.headers).get('Cache-Control');
      if (arm && cacheControl === 'no-store' && ((status === 200 && body instanceof Uint8Array) || (status === 202 && body === null))) {
        arm = false;
        events.push('response-constructed:' + String(status));
        const target = controller;
        queueMicrotask(() => {
          events.push('abort-microtask');
          target.abort();
        });
      }
    }
  }
  globalThis.Response = AbortOnCommitResponse;
  try {
    // Normal 200 control (no abort).
    const normal200 = await handler(request('tools/call', valid));
    assert.equal(normal200.status, 200);
    assert.equal(normal200.headers.get('Cache-Control'), 'no-store');
    assert.match(await normal200.text(), /receivedCount/);

    // Late abort during finally { await sdk.close(); } on 200 response.
    events = [];
    controller = new AbortController();
    arm = true;
    const late200 = await handler(request('tools/call', valid, { signal: controller.signal }));
    events.push('handler-return');
    assert.deepEqual(events, ['response-constructed:200', 'abort-microtask', 'handler-return']);
    assert.equal(late200.status, 400);
    assert.equal(late200.headers.get('Cache-Control'), 'no-store');
    assert.doesNotMatch(await late200.text(), /receivedCount|persistedSources/);

    // Normal 202 control (no abort).
    const normal202 = await handler(notificationRequest('notifications/initialized'));
    assert.equal(normal202.status, 202);
    assert.equal(normal202.headers.get('Cache-Control'), 'no-store');
    assert.equal(await normal202.text(), '');

    // Late abort during finally { await sdk.close(); } on 202 response.
    events = [];
    controller = new AbortController();
    arm = true;
    const late202 = await handler(notificationRequest('notifications/initialized', { signal: controller.signal }));
    events.push('handler-return');
    assert.deepEqual(events, ['response-constructed:202', 'abort-microtask', 'handler-return']);
    assert.equal(late202.status, 400);
    assert.equal(late202.headers.get('Cache-Control'), 'no-store');
    assert.match(await late202.text(), /invalid_request/);
  } finally {
    globalThis.Response = OriginalResponse;
  }
});

for (const version of ['2026-07-28'] as const) {
  test('actual client abort does not resolve a cancelled call as success '+version,{timeout:5000},async()=>{
    let release!: () => void, started!: () => void;
    const blocked=new Promise<void>(r=>{release=r}), entered=new Promise<void>(r=>{started=r});
    const handler=createCollectionProgressMcpHandler({async authenticate(){return identity()}},{async getCollectionProgress(){started();await blocked;return {receivedCount:1,persistedSources:1,parts:1,partsPersisted:1,complete:true}}},endpoint);
    const client=new Client({name:'proof',version:'1'},{versionNegotiation:{mode:{pin:version}},supportedProtocolVersions:[version]});
    const trace: {method:unknown,status:number,aborted:boolean,body:string}[]=[];
    const transport=new StreamableHTTPClientTransport(new URL(endpoint),{requestInit:{headers:{Authorization:headers.Authorization}},fetch:async(input,init)=>{
      const req=new Request(input,init);let method:unknown;
      if(req.method==='POST')method=(await req.clone().json() as {method:unknown}).method;
      const res=await handler(req);
      trace.push({method,status:res.status,aborted:req.signal.aborted,body:await res.clone().text()});
      return res;
    }});
    try{
      await client.connect(transport);
      const controller=new AbortController();
      const call=client.callTool({name:descriptor.mcp.name,arguments:selector()},{signal:controller.signal,timeout:2000});
      const failed=assert.rejects(call);
      await entered;
      controller.abort();
      await failed;
      release();
      // Wait for the terminal HTTP receipt, not for a fabricated backend cancellation.
      for(let i=0;i<100&&!trace.some(x=>x.method==='tools/call');i++)await new Promise(r=>setTimeout(r,10));
      const terminal=trace.find(x=>x.method==='tools/call');
      assert.ok(terminal,'call transport terminal receipt absent');
      assert.ok(terminal.status!==200||!/receivedCount/.test(terminal.body),JSON.stringify(trace.map(({method,status,aborted,body})=>({method,status,aborted,hasProgress:body.includes('receivedCount')}))));
    }finally{release();await client.close()}
  });
}

test('modern wire cache hints are private and immediately stale, with no HTTP caching', async () => {
  const handler = createCollectionProgressMcpHandler({async authenticate(){return identity()}},{async getCollectionProgress(){return {receivedCount:1,persistedSources:1,parts:1,partsPersisted:1,complete:true}}},endpoint);
  const client = new Client({name:'proof',version:'1'},{versionNegotiation:{mode:{pin:'2026-07-28'}},supportedProtocolVersions:['2026-07-28']});
  const receipts = new Map<string,Record<string,unknown>>();
  const transport = new StreamableHTTPClientTransport(new URL(endpoint),{requestInit:{headers:{Authorization:headers.Authorization}},fetch:async(input,init)=>{
    const req=new Request(input,init);
    const message=await req.clone().json() as {method:string};
    const res=await handler(req);
    assert.equal(res.headers.get('Cache-Control'),'no-store');
    assert.equal(res.headers.get('mcp-session-id'),null);
    const envelope=await res.clone().json() as {result:Record<string,unknown>};
    receipts.set(message.method,envelope.result);
    return res;
  }});
  try {
    await client.connect(transport);
    await client.listTools();
    await client.callTool({name:descriptor.mcp.name,arguments:selector()});
    for (const method of ['server/discover','tools/list']){
      const receipt=receipts.get(method);
      assert.ok(receipt,method);
      assert.equal(receipt.ttlMs,0,method);
      assert.equal(receipt.cacheScope,'private',method);
    }
    assert.ok(receipts.has('tools/call'));
  } finally {await client.close()}
});

for(const version of ['2026-07-28'] as const){
  test('concurrent scoped clients with identical request and collection IDs never share tenant state '+version, async t=>{
    const repo=await repository(t);
    const a=partedBatches(2,1,'')[0]!, b=batch('beta');
    assert.equal(a.collection.id,b.collection.id);
    await repo.persistCollection(alpha,a);
    await repo.persistCollection(beta,b);
    const principalFor=(tenant:'alpha'|'beta')=>issueAuthenticatedPrincipal({principalId:'synthetic-'+tenant,tenantId:'tenant-'+tenant,grants:[],readGrants:[sourceContext(batch(tenant))]});
    let authCount=0;
    const handler=createCollectionProgressMcpHandler({async authenticate(token){
      authCount++;
      return token===synthetic.alphaCredential?principalFor('alpha'):token===synthetic.betaCredential?principalFor('beta'):null;
    }},createCollectionProgressService(repo),endpoint);
    const connect=async(token:string)=>{
      const client=new Client({name:'identical-client',version:'1'},{versionNegotiation:{mode:{pin:version}},supportedProtocolVersions:[version]});
      const transport=new StreamableHTTPClientTransport(new URL(endpoint),{requestInit:{headers:{Authorization:'Bearer '+token}},fetch:async(input,init)=>handler(new Request(input,init))});
      await client.connect(transport);
      return client;
    };
    const [ca,cb]=await Promise.all([connect(synthetic.alphaCredential),connect(synthetic.betaCredential)]);
    try{
      const call=(client:Client,arguments_:ReturnType<typeof selector>)=>client.callTool({name:descriptor.mcp.name,arguments:arguments_});
      const before=authCount;
      const [ra,rb,denyA,denyB]=await Promise.all([call(ca,selector(a)),call(cb,selector(b)),call(ca,selector(b)),call(cb,selector(a))]);
      assert.deepEqual(ra.structuredContent,{receivedCount:2,persistedSources:1,parts:2,partsPersisted:1,complete:false});
      assert.deepEqual(rb.structuredContent,{receivedCount:1,persistedSources:1,parts:1,partsPersisted:1,complete:true});
      assert.equal(denyA.isError,true);assert.equal(denyB.isError,true);
      assert.deepEqual(denyA.content,denyB.content);
      assert.ok(authCount>=before+4);
    }finally{await Promise.all([ca.close(),cb.close()])}
  });
}

test('strict SDK rejects actual legacy initialization and direct legacy tool calls without invoking service', async () => {
  let calls=0;
  const handler=createCollectionProgressMcpHandler({async authenticate(){return identity()}},{async getCollectionProgress(){calls++;throw new Error('must-not-run')}},endpoint);
  const trace: {method:string,status:number,body:string}[]=[];
  const client=new Client({name:'legacy-proof',version:'1'},{versionNegotiation:{mode:'legacy'},supportedProtocolVersions:['2025-11-25']});
  const transport=new StreamableHTTPClientTransport(new URL(endpoint),{requestInit:{headers:{Authorization:headers.Authorization}},fetch:async(input,init)=>{
    const req=new Request(input,init);
    const message=await req.clone().json() as {method:string};
    const res=await handler(req);
    trace.push({method:message.method,status:res.status,body:await res.clone().text()});
    return res;
  }});
  try {
    await assert.rejects(client.connect(transport));
    assert.ok(trace.some(x=>x.method==='initialize' && x.status>=400));
    assert.notEqual(client.getProtocolEra(),'legacy');
    const response=await handler(new Request(endpoint,{method:'POST',headers:{...headers,'MCP-Protocol-Version':'2025-11-25'},body:JSON.stringify({jsonrpc:'2.0',id:9,method:'tools/call',params:{name:descriptor.mcp.name,arguments:selector()}})}));
    assert.ok(response.status>=400);
    const all=trace.map(x=>x.body).join(' ')+await response.text();
    assert.doesNotMatch(all,/receivedCount|persistedSources|must-not-run/);
    assert.ok(!all.includes(credential));
    assert.equal(calls,0);
  } finally { await client.close() }
});

test('automatic client fallback cannot bypass the modern-only SDK boundary', {timeout:5000},async () => {
  let calls=0;
  const handler=createCollectionProgressMcpHandler({async authenticate(){return identity()}},{async getCollectionProgress(){calls++;throw new Error('must-not-run')}},endpoint);
  const client=new Client({name:'auto-proof',version:'1'},{versionNegotiation:{mode:'auto'},supportedProtocolVersions:['2026-07-28','2025-11-25']});
  const trace: {method:string,status:number}[]=[];
  const transport=new StreamableHTTPClientTransport(new URL(endpoint),{requestInit:{headers:{Authorization:headers.Authorization}},fetch:async(input,init)=>{
    const req=new Request(input,init);
    const message=await req.clone().json() as {method:string};
    // Model a failed discovery at the client transport edge, then send any
    // subsequent fallback request to the actual strict SDK handler.
    const res=message.method==='server/discover'?new Response(null,{status:404}):await handler(req);
    trace.push({method:message.method,status:res.status});
    return res;
  }});
  try{
    await assert.rejects(client.connect(transport));
    assert.ok(trace.some(x=>x.method==='server/discover' && x.status===404));
    assert.ok(trace.some(x=>x.method==='initialize' && x.status>=400),JSON.stringify(trace));
    assert.notEqual(client.getProtocolEra(),'legacy');
    assert.equal(calls,0);
  }finally{await client.close()}
});
