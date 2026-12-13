/* Agentaus IDE companion (MCP server) tests.
 *
 * Drives createIdeServer through its dispatch layer exactly as an IDE would:
 * one JSON-RPC 2.0 request per line, and checks the handshake, tool listing,
 * error mapping and the read/version-checked-write/backup/undo cycle against a
 * real private companion. One smoke test spawns the actual process over stdio;
 * the spawned process requires Node.js 22+ like the launchers do, so that test
 * is skipped on older Node.  Run with:  node --test ide/mcp-server.test.mjs
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import {
  createIdeServer,
  parseNodeMajor,
  nodeMajor,
  TOOL_SPECS,
  PROTOCOL_VERSION
} from './mcp-server.mjs';

let rootDir = '';
let stateDir = '';
let server = null;

before(async () => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentaus-ide-root-'));
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentaus-ide-state-'));
  server = await createIdeServer({ roots: [rootDir], stateDir });
});

after(() => {
  if (server) server.close();
  if (rootDir) fs.rmSync(rootDir, { recursive: true, force: true });
  if (stateDir) fs.rmSync(stateDir, { recursive: true, force: true });
});

/* Send one request line and resolve with the JSON-RPC response object. */
async function callServer(line) {
  return server.handle(line);
}

function toolCall(name, arguments_) {
  return JSON.stringify({ jsonrpc: '2.0', id: Math.floor(Math.random() * 100000), method: 'tools/call', params: { name, arguments: arguments_ } });
}

function resultText(reply) {
  return JSON.parse(reply.result.content[0].text);
}

/* A real search backend stub on an ephemeral port, exercising the MCP server's
 * outbound path through a search-enabled ide server with no mocks.  Returns
 * {url, close}; the handler decides the response per request. */
function startSearchStub(handler) {
  const server = createServer((req, res) => {
    try {
      handler(req, res);
    } catch (error) {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      }
      res.end(JSON.stringify({ error: { message: String((error && error.message) || error), code: '' } }));
    }
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        url: 'http://127.0.0.1:' + port + '/search?format=json',
        close: () => {
          try { server.close(); } catch { /* already closing */ }
        }
      });
    });
  });
}

function searchJson(items) { return JSON.stringify({ results: items }); }

test('an MCP client completes the initialize handshake and lists the tools', async () => {
  const init = await callServer(JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'test', version: '0' } }
  }));
  assert.equal(init.id, 1);
  assert.deepEqual(init.result.capabilities, {});
  assert.equal(init.result.protocolVersion, '2025-11-25');
  assert.equal(init.result.serverInfo.name, 'agentaus-ide-companion');
  assert.equal(init.result.serverInfo.version, '1');

  const ping = await callServer(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }));
  assert.deepEqual(ping.result, {});

  const listed = await callServer(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }));
  const names = listed.result.tools.map((t) => t.name);
  assert.deepEqual(names, TOOL_SPECS.map((t) => t.name));
  assert.equal(names.length, 8);
  const defined = new Set(names);
  assert(defined.has('agentaus_health'));
  assert(defined.has('agentaus_list'));
  assert(defined.has('agentaus_stat'));
  assert(defined.has('agentaus_read'));
  assert(defined.has('agentaus_write'));
  assert(defined.has('agentaus_backups'));
  assert(defined.has('agentaus_undo'));
  assert(defined.has('agentaus_search'));
  assert(listed.result.tools.every((t) => t.inputSchema && t.inputSchema.additionalProperties === false));
});

test('the full read, version-checked-write, backup and Undo cycle works through the MCP tools', async () => {
  const health = resultText(await callServer(toolCall('agentaus_health', {})));
  assert.equal(health.ok, true);
  assert.equal(health.service, 'agentaus-pc-companion');
  const rootId = health.roots[0].id;
  assert.match(rootId, /^[a-zA-Z0-9_-]{1,100}$/);

  const writeNew = resultText(await callServer(toolCall('agentaus_write', { rootId, path: 'notes.txt', content: 'one\n' })));
  assert.equal(writeNew.path, 'notes.txt');
  assert.match(writeNew.sha256, /^[a-f0-9]{64}$/);

  const listing = resultText(await callServer(toolCall('agentaus_list', { rootId })));
  assert(listing.entries.some((e) => e.name === 'notes.txt'));

  const firstRead = resultText(await callServer(toolCall('agentaus_read', { rootId, path: 'notes.txt' })));
  assert.equal(firstRead.encoding, 'utf-8');
  assert.equal(firstRead.content, 'one\n');
  assert.equal(firstRead.sha256, writeNew.sha256);
  /* The read endpoint always answers with the byte-string media type; stat is
   * where the friendly entry type comes from. */
  assert.equal(firstRead.type, 'application/octet-stream');

  const overwrite = resultText(await callServer(toolCall('agentaus_write', { rootId, path: 'notes.txt', content: 'two\n', expectedSha256: firstRead.sha256 })));
  assert.notEqual(overwrite.sha256, writeNew.sha256);

  /* A write with a stale expectedSha256 must surface as a version conflict the
   * IDE's model can act on, and the session must stay alive afterwards. */
  const conflict = await callServer(toolCall('agentaus_write', { rootId, path: 'notes.txt', content: 'three\n', expectedSha256: writeNew.sha256 }));
  assert.equal(conflict.error.code, -32000);
  assert.equal(conflict.error.data.code, 'InvalidStateError');
  assert.equal(conflict.error.data.status, 409);
  assert.match(conflict.error.message, /changed after/);

  /* Refresh, retry, then back up and Undo the latest change. */
  const fresh = resultText(await callServer(toolCall('agentaus_read', { rootId, path: 'notes.txt' })));
  assert.equal(fresh.content, 'two\n');
  const second = resultText(await callServer(toolCall('agentaus_write', { rootId, path: 'notes.txt', content: 'three\n', expectedSha256: fresh.sha256 })));
  assert.notEqual(second.sha256, overwrite.sha256);

  const backups = resultText(await callServer(toolCall('agentaus_backups', { rootId })));
  const changes = backups.backups.filter((b) => b.path === 'notes.txt' && b.status === 'available');
  assert.equal(changes.length, 3);
  changes.sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
  const latest = changes[changes.length - 1];
  const undone = await callServer(toolCall('agentaus_undo', { rootId, backupId: latest.id }));
  assert.equal(resultText(undone).ok, true);

  const afterUndo = resultText(await callServer(toolCall('agentaus_read', { rootId, path: 'notes.txt' })));
  assert.equal(afterUndo.content, 'two\n');

  const st = resultText(await callServer(toolCall('agentaus_stat', { rootId, path: 'notes.txt' })));
  assert.equal(st.type, 'file');
  assert.equal(st.size, Buffer.byteLength('two\n'));
});

test('binary files come back as base64 and write accepts contentBase64', async () => {
  const health = resultText(await callServer(toolCall('agentaus_health', {})));
  const rootId = health.roots[0].id;
  const bytes = Buffer.from([0, 255, 1, 2, 13, 10]);
  const made = resultText(await callServer(toolCall('agentaus_write', { rootId, path: 'blob.bin', contentBase64: bytes.toString('base64') })));
  assert.match(made.sha256, /^[a-f0-9]{64}$/);
  const got = resultText(await callServer(toolCall('agentaus_read', { rootId, path: 'blob.bin' })));
  assert.equal(got.encoding, 'base64');
  assert.equal(got.content, undefined);
  assert.equal(Buffer.from(got.contentBase64, 'base64').toString('base64'), bytes.toString('base64'));
});

test('agentaus_write requires exactly one of content or contentBase64', async () => {
  const health = resultText(await callServer(toolCall('agentaus_health', {})));
  const rootId = health.roots[0].id;
  const both = await callServer(toolCall('agentaus_write', { rootId, path: 'x.txt', content: 'a', contentBase64: 'YQ==' }));
  assert.equal(both.error.code, -32602);
  const neither = await callServer(toolCall('agentaus_write', { rootId, path: 'x.txt' }));
  assert.equal(neither.error.code, -32602);
  const malformed = await callServer(toolCall('agentaus_write', { rootId, path: 'x.txt', contentBase64: '!!!!' }));
  assert.equal(malformed.error.code, -32602);
  assert.match(malformed.error.message, /not valid base64/);
});

test('agentaus_search round-trips through a search-enabled ide server', async () => {
  let stub = null;
  let searchServer = null;
  try {
    const items = [
      { title: 'One', url: 'https://one.example.com/p', content: 'First result.' },
      { title: 'Two', url: 'http://two.example.com/p', content: 'Second result.' }
    ];
    stub = await startSearchStub((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(searchJson(items));
    });
    searchServer = await createIdeServer({ roots: [rootDir], stateDir, allowSearch: true, searchUrl: stub.url });

    const reply = await searchServer.handle(toolCall('agentaus_search', { query: 'the weather' }));
    assert.equal(reply.error, undefined);
    const result = resultText(reply);
    assert.equal(result.query, 'the weather');
    assert.equal(result.results.length, 2);
    for (const item of result.results) {
      assert.equal(typeof item.title, 'string');
      assert.equal(typeof item.url, 'string');
      assert.equal(typeof item.snippet, 'string');
      assert.match(item.url, /^https?:\/\//);
    }
    assert.equal(result.truncated, false);
    assert.equal(result.skippedCount, 0);
  } finally {
    if (searchServer) searchServer.close();
    if (stub) stub.close();
  }
});

test('agentaus_search on a disabled ide server maps to a JSON-RPC error with the 403', async () => {
  /* The shared server is never started with --allow-search. */
  const reply = await callServer(toolCall('agentaus_search', { query: 'anything' }));
  assert.equal(reply.error.code, -32000);
  assert.equal(reply.error.data.code, 'NotAllowedError');
  assert.equal(reply.error.data.status, 403);
});

test('invalid paths, oversized files and unknown requests map to the JSON-RPC error codes', async () => {
  const health = resultText(await callServer(toolCall('agentaus_health', {})));
  const rootId = health.roots[0].id;

  const escape = await callServer(toolCall('agentaus_read', { rootId, path: '../escape.txt' }));
  assert.equal(escape.error.code, -32000);
  /* The client rejects the bad path synchronously, carrying the wire code the
   * companion assigns to validation failures. */
  assert.equal(escape.error.data.code, 'SecurityError');
  assert.equal(escape.error.data.status, 400);

  const big = await callServer(toolCall('agentaus_write', { rootId, path: 'big.bin', content: 'x'.repeat(20 * 1024 * 1024 + 1) }));
  assert.equal(big.error.code, -32000);
  assert.equal(big.error.data.code, 'FileTooLargeError');
});

test('unknown tools, unknown methods, notifications and malformed lines get the protocol replies', async () => {
  const unknownTool = await callServer(JSON.stringify({ jsonrpc: '2.0', id: 41, method: 'tools/call', params: { name: 'agentaus_frobnicate', arguments: {} } }));
  assert.equal(unknownTool.error.code, -32602);
  assert.match(unknownTool.error.message, /Unknown tool: agentaus_frobnicate/);

  const unknownMethod = await callServer(JSON.stringify({ jsonrpc: '2.0', id: 42, method: 'bogus/method' }));
  assert.equal(unknownMethod.error.code, -32601);
  assert.match(unknownMethod.error.message, /Method not found: bogus\/method/);

  const notification = await callServer(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }));
  assert.equal(notification, null);

  const empty = await callServer('   \n');
  assert.equal(empty, null);

  const badJson = await callServer('{ not json');
  assert.equal(badJson.id, null);
  assert.equal(badJson.error.code, -32700);

  const notObject = await callServer('42');
  assert.equal(notObject.id, null);
  assert.equal(notObject.error.code, -32600);
});

test('list truncation is surfaced to the IDE instead of a silent short listing', async () => {
  const health = resultText(await callServer(toolCall('agentaus_health', {})));
  const rootId = health.roots[0].id;
  /* Earlier tests created files in the shared root; remove them so the count
   * below is deterministic. */
  for (const name of ['notes.txt', 'blob.bin']) {
    fs.rmSync(path.join(rootDir, name), { force: true });
  }
  for (let i = 0; i < 201; i++) {
    fs.writeFileSync(path.join(rootDir, 'bulk-' + String(i).padStart(3, '0') + '.txt'), '');
  }
  const listing = resultText(await callServer(toolCall('agentaus_list', { rootId })));
  assert.equal(listing.entries.length, 200);
  assert.equal(listing.truncated, true);
  assert.equal(listing.skippedCount, 1);
});

test('the version gate parser accepts version-prefixed and bare versions', () => {
  assert.equal(parseNodeMajor('v22.11.0'), 22);
  assert.equal(parseNodeMajor('22.11.0'), 22);
  assert.equal(parseNodeMajor('v18.20.4'), 18);
  assert.equal(parseNodeMajor('v22'), 22);
  assert.equal(parseNodeMajor(''), 0);
  assert.equal(parseNodeMajor('banana'), 0);
  assert.equal(parseNodeMajor(undefined), 0);
  assert(typeof nodeMajor() === 'number');
});

test('the real process streams a large read over stdio and exits cleanly on end of input', { skip: nodeMajor() < 22 }, async () => {
  const childDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentaus-ide-spawn-'));
  const child = spawn(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), 'mcp-server.mjs'), '--root', childDir], {
    cwd: path.dirname(fileURLToPath(import.meta.url)),
    stdio: ['pipe', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', () => { /* drained so a noisy child cannot stall */ });
  const waitForLine = (n) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('child never produced ' + n + ' reply lines')), 20000);
    const scan = () => {
      let count = 0;
      for (let i = 0; i < output.length; i++) {
        if (output[i] === '\n' && ++count === n) {
          child.stdout.off('data', scan);
          clearTimeout(timer);
          resolve(output.slice(0, i));
          return;
        }
      }
    };
    child.stdout.on('data', scan);
  });
  try {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'spawn-test', version: '0' } } }) + '\n');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'agentaus_health', arguments: {} } }) + '\n');
    const firstTwo = (await waitForLine(2)).split('\n');
    const health = JSON.parse(JSON.parse(firstTwo[1]).result.content[0].text);
    assert.equal(JSON.parse(firstTwo[0]).result.serverInfo.name, 'agentaus-ide-companion');
    assert.equal(health.ok, true);
    const rootId = health.roots[0].id;
    const big = 'x'.repeat(2 * 1024 * 1024);
    /* A reply far larger than the stdio pipe buffer plus immediate end of input
     * is exactly the case that truncated under process.exit(); the process must
     * drain stdout and exit 0 with one complete, parseable reply per request. */
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'agentaus_write', arguments: { rootId, path: 'big.txt', content: big } } }) + '\n');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'agentaus_read', arguments: { rootId, path: 'big.txt' } } }) + '\n');
    child.stdin.end();
    const code = await new Promise((resolve, reject) => {
      const fail = (error) => { clearTimeout(timer); reject(error); };
      const timer = setTimeout(() => { child.kill(); fail(new Error('child did not exit after stdin closed')); }, 20000);
      child.on('error', fail);
      child.on('exit', (c) => { clearTimeout(timer); resolve(c); });
    });
    assert.equal(code, 0);
    const lines = output.split('\n').filter((l) => l !== '');
    assert.equal(lines.length, 4);
    const payload = JSON.parse(JSON.parse(lines[3]).result.content[0].text);
    assert.equal(payload.size, big.length);
    assert.equal(payload.content, big);
  } finally {
    child.kill();
    fs.rmSync(childDir, { recursive: true, force: true });
  }
});
