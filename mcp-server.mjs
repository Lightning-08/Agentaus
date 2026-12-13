#!/usr/bin/env node
/* Agentaus IDE companion (MCP server)
 *
 * Lets an AI-assisted IDE read and edit files in folders you approve, through
 * the same companion protocol as the Agentaus app (server.mjs).  VS Code
 * (GitHub Copilot) and JetBrains AI Assistant start this file as a Model
 * Context Protocol (MCP) server over stdio.  The companion runs inside this
 * process on a private local port and a new pairing token is generated for the
 * session, so no token ever needs to be copied or typed.
 *
 *   stdin    one JSON-RPC 2.0 message per line; end of input ends the session
 *   stdout  JSON-RPC responses only; nothing else is written here
 *   stderr  diagnostics only
 *
 * Usage:
 *   node ide/mcp-server.mjs --root <folder> [--root <folder> ...] [--state-dir <dir>]
 *                          [--allow-search] [--search-url <url>]
 *
 * Tools:
 *   agentaus_health                  Describe the companion and list the approved
 *                                    folders as root ids.  Call this first.
 *   agentaus_list   {rootId, path?}   List a folder's entries.
 *   agentaus_stat   {rootId, path}    Describe one file or folder.
 *   agentaus_read   {rootId, path}    Read one file.  Valid UTF-8 bytes come
 *                                    back as text; everything else as base64.
 *   agentaus_write  {rootId, path, content?, contentBase64?, expectedSha256?}
 *                                    Write one file with exactly one of
 *                                    content or contentBase64.  Pass the
 *                                    sha256 from the last agentaus_read of the
 *                                    same path.
 *   agentaus_backups {rootId}         List saved changes available for Undo.
 *   agentaus_undo  {rootId, backupId} Restore a saved change.
 *   agentaus_search {query}           Live web search through the companion.
 *
 * Requires Node.js 22 or newer.
 */

import * as nodePath from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { startCompanion, decodeBase64 } from '../server.mjs';

const require = createRequire(import.meta.url);
const { createClient } = require('../client.js');

const PROTOCOL_VERSION = '2025-11-25';
const JSONRPC_VERSION = '2.0';
const SERVER_NAME = 'agentaus-ide-companion';
const SERVER_VERSION = '1';

class InvalidParamsError extends Error {}

/* The launchers gate on the major Node version; the IDE launches this file
 * directly, so this module performs the same check itself. */
function parseNodeMajor(raw) {
  const match = /^v?(\d+)/.exec(typeof raw === 'string' ? raw : '');
  return match ? Number(match[1]) : 0;
}

function nodeMajor() {
  return parseNodeMajor((process.versions && process.versions.node) || process.version || '');
}

/* The companion always returns bytes; this layer adds an encoding field so the
 * IDE can decide whether to edit text or carry base64. */
function decodeRead(result) {
  const bytes = Buffer.from(result.contentBase64, 'base64');
  const content = bytes.toString('utf8');
  const base = {
    path: result.path,
    size: result.size,
    sha256: result.sha256,
    lastModified: result.lastModified,
    type: result.type
  };
  if (Buffer.from(content, 'utf8').equals(bytes)) {
    return Object.assign({}, base, { encoding: 'utf-8', content });
  }
  return Object.assign({}, base, { encoding: 'base64', contentBase64: result.contentBase64 });
}

const TOOL_SPECS = [
  {
    name: 'agentaus_health',
    description: 'Describe the local Agentaus companion for this IDE session. Returns the approved folders as root ids. Call this first to discover rootId values; every other tool takes a rootId.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false
    }
  },
  {
    name: 'agentaus_list',
    description: 'List the entries of a folder inside an approved root. Returns { entries, truncated, skippedCount }; when truncated is true the folder has more entries than returned, so list its subfolders instead of assuming the listing is complete.',
    inputSchema: {
      type: 'object',
      properties: {
        rootId: { type: 'string', description: 'A root id from agentaus_health.' },
        path: { type: 'string', description: 'Optional relative folder path inside the root, or omit it to list the root itself.' }
      },
      required: ['rootId'],
      additionalProperties: false
    }
  },
  {
    name: 'agentaus_stat',
    description: 'Describe one file or folder inside an approved root: type, size in bytes and last-modified time.',
    inputSchema: {
      type: 'object',
      properties: {
        rootId: { type: 'string', description: 'A root id from agentaus_health.' },
        path: { type: 'string', description: 'Relative path inside the root.' }
      },
      required: ['rootId', 'path'],
      additionalProperties: false
    }
  },
  {
    name: 'agentaus_read',
    description: 'Read one file inside an approved root. Returns the file as UTF-8 text with "encoding": "utf-8" when the bytes are valid UTF-8, otherwise as base64 with "encoding": "base64" and "contentBase64". Remember the returned sha256 and pass it back as expectedSha256 when writing to the same file. Files over 20 MiB are refused.',
    inputSchema: {
      type: 'object',
      properties: {
        rootId: { type: 'string', description: 'A root id from agentaus_health.' },
        path: { type: 'string', description: 'Relative file path inside the root.' }
      },
      required: ['rootId', 'path'],
      additionalProperties: false
    }
  },
  {
    name: 'agentaus_write',
    description: 'Write one file inside an approved root. Provide exactly one of content (UTF-8 text) or contentBase64 (binary). For a file that already exists, pass the expectedSha256 returned by the last agentaus_read of that path; if the file changed since then the write is refused as a version conflict and the file must be read again. Omit expectedSha256 for a new file. Every write keeps a local backup that agentaus_backups and agentaus_undo can restore. Files over 20 MiB are refused.',
    inputSchema: {
      type: 'object',
      properties: {
        rootId: { type: 'string', description: 'A root id from agentaus_health.' },
        path: { type: 'string', description: 'Relative file path inside the root.' },
        content: { type: 'string', description: 'The complete file content as UTF-8 text. Use this for text files.' },
        contentBase64: { type: 'string', description: 'The complete file content as strict base64 with no whitespace. Use this for binary files.' },
        expectedSha256: { type: 'string', description: 'The sha256 returned by the last agentaus_read of this path. Omit for new files.' }
      },
      required: ['rootId', 'path'],
      additionalProperties: false
    }
  },
  {
    name: 'agentaus_backups',
    description: 'List saved changes for an approved root. Each listed change has an id that agentaus_undo accepts.',
    inputSchema: {
      type: 'object',
      properties: {
        rootId: { type: 'string', description: 'A root id from agentaus_health.' }
      },
      required: ['rootId'],
      additionalProperties: false
    }
  },
  {
    name: 'agentaus_undo',
    description: 'Restore the bytes recorded in a saved change for a path. Only the latest saved change of a path can be undone; undoing is itself backed up.',
    inputSchema: {
      type: 'object',
      properties: {
        rootId: { type: 'string', description: 'A root id from agentaus_health.' },
        backupId: { type: 'string', description: 'A backup id from agentaus_backups.' }
      },
      required: ['rootId', 'backupId'],
      additionalProperties: false
    }
  },
  {
    name: 'agentaus_search',
    description: 'Live web search through the local companion. Searches the configured backend (--search-url, started with --allow-search); refuses with NotAllowedError when search is not enabled for this run. Returns up to 10 snippet results ({title, url, snippet}) plus query, truncated and skippedCount, and never fetches the pages themselves. Backend failures map to BadGatewayError and timeouts to GatewayTimeoutError.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'The search query; 1 to 4096 characters.' }
      },
      required: ['query'],
      additionalProperties: false
    }
  }
];

function toolHandler(name, client) {
  switch (name) {
    case 'agentaus_health':
      return () => client.health();
    case 'agentaus_list':
      return (args) => client.list(args.rootId, args.path !== undefined && args.path !== null ? args.path : '');
    case 'agentaus_stat':
      return (args) => client.stat(args.rootId, args.path);
    case 'agentaus_read':
      return (args) => Promise.resolve(client.read(args.rootId, args.path)).then(decodeRead);
    case 'agentaus_write':
      return (args) => {
        const hasText = typeof args.content === 'string';
        const hasBase64 = typeof args.contentBase64 === 'string';
        if (hasText === hasBase64) {
          throw new InvalidParamsError('agentaus_write needs exactly one of content or contentBase64.');
        }
        let bytes;
        if (hasBase64) {
          try {
            bytes = decodeBase64(args.contentBase64);
          } catch (error) {
            /* decodeBase64 is the companion's own strict validator; it throws
             * HTTP-style failures (400 for malformed data, 413 when too big).
             * The IDE must not silently write altered bytes, so malformed base64
             * is an invalid parameter, while oversize stays FileTooLargeError. */
            if (error && error.status === 413) throw error;
            throw new InvalidParamsError('contentBase64 is not valid base64.');
          }
        } else {
          bytes = Buffer.from(args.content, 'utf8');
        }
        return client.write(args.rootId, args.path, bytes, args.expectedSha256);
      };
    case 'agentaus_backups':
      return (args) => client.backups(args.rootId);
    case 'agentaus_undo':
      return (args) => client.undo(args.rootId, args.backupId);
    case 'agentaus_search':
      return (args) => client.search(args.query);
  }
  return null;
}

/* Turn one JSON-RPC line into a reply object, or null when nothing is sent.
 * Empty lines and notifications (no "id") never get a reply. */
function dispatch(line, tools, redact) {
  if (line.trim() === '') return Promise.resolve(null);
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return Promise.resolve({ jsonrpc: JSONRPC_VERSION, id: null, error: { code: -32700, message: 'Parse error' } });
  }
  if (typeof message !== 'object' || message === null || Array.isArray(message)) {
    return Promise.resolve({ jsonrpc: JSONRPC_VERSION, id: null, error: { code: -32600, message: 'Invalid Request' } });
  }
  if (!Object.prototype.hasOwnProperty.call(message, 'id')) return Promise.resolve(null);
  const id = message.id;
  const respond = (result) => ({ jsonrpc: JSONRPC_VERSION, id, result });
  if (message.method === 'initialize') {
    return Promise.resolve(respond({
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      serverInfo: { name: SERVER_NAME, version: SERVER_VERSION }
    }));
  }
  if (message.method === 'ping') {
    return Promise.resolve(respond({}));
  }
  if (message.method === 'tools/list') {
    return Promise.resolve(respond({ tools: TOOL_SPECS }));
  }
  if (message.method !== 'tools/call') {
    return Promise.resolve({
      jsonrpc: JSONRPC_VERSION,
      id,
      error: { code: -32601, message: 'Method not found: ' + (typeof message.method === 'string' ? message.method : '') }
    });
  }
  const params = message.params;
  const name = params && typeof params === 'object' && !Array.isArray(params) && typeof params.name === 'string' ? params.name : '';
  const fn = tools[name];
  if (!fn) {
    return Promise.resolve({ jsonrpc: JSONRPC_VERSION, id, error: { code: -32602, message: 'Unknown tool: ' + name } });
  }
  const args = params && typeof params === 'object' && !Array.isArray(params) && typeof params.arguments === 'object' && params.arguments !== null && !Array.isArray(params.arguments)
    ? params.arguments
    : {};
  return Promise.resolve()
    .then(() => fn(args))
    .then((payload) => respond({ content: [{ type: 'text', text: JSON.stringify(payload) }] }))
    .catch((error) => {
      if (error instanceof InvalidParamsError) {
        return { jsonrpc: JSONRPC_VERSION, id, error: { code: -32602, message: redact(error.message) } };
      }
      return {
        jsonrpc: JSONRPC_VERSION,
        id,
        error: {
          code: -32000,
          message: redact(error && error.message),
          data: { code: error && error.code, status: error && error.status }
        }
      };
    });
}

/* Start a private companion inside this process and expose its operations.
 * Resolves with { client, tools, handle, close }. */
async function createIdeServer(options = {}) {
  const companion = await startCompanion({
    roots: options.roots,
    stateDir: options.stateDir,
    port: 0,
    allowSearch: options.allowSearch,
    searchUrl: options.searchUrl,
    searchTimeoutMs: options.searchTimeoutMs
  });
  const client = createClient({ url: companion.url, token: companion.token });
  const secret = companion.token;
  const redact = (value) => (typeof value === 'string' && secret ? value.split(secret).join('[token hidden]') : String(value));
  const tools = {};
  for (const spec of TOOL_SPECS) {
    tools[spec.name] = toolHandler(spec.name, client);
  }
  return {
    client,
    tools,
    handle: (line) => dispatch(line, tools, redact),
    close: companion.close
  };
}

function helpText() {
  return [
    'Agentaus IDE companion (MCP server) for AI-assisted IDEs',
    '',
    'Usage: node ide/mcp-server.mjs [options]',
    '',
    '  --root <folder>     Approve a folder the IDE may read and edit. Repeat this',
    '                     option to approve several.',
    '  --state-dir <dir>   Directory for local backups. Default: a private folder in',
    '                     the system temp directory for this user.',
    '  --allow-search      Enable the agentaus_search web-search tool for this run.',
    '  --search-url <url>  Backend the search tool queries. An http(s) URL whose',
    '                     JSON response lists results as {title, url, snippet}.',
    '                     Examples: a SearXNG instance like',
    '                     "http://127.0.0.1:8888/search?format=json". Required when',
    '                     --allow-search is used.',
    '  --help              Show this help text.',
    '',
    'This process speaks MCP over stdio: the IDE starts it and uses its tools to',
    'read and edit files in the approved folders. stdout carries JSON-RPC only.',
    '',
    'Requires Node.js 22 or newer.'
  ].join('\n');
}

function parseArgs(argv) {
  const opts = { roots: [], stateDir: '', allowSearch: false, searchUrl: '' };
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
      continue;
    }
    if (arg === '--root') {
      const value = argv[i + 1];
      if (typeof value !== 'string' || value === '') {
        throw new Error('--root expects a folder path. For example: --root "C:\\Users\\YourName\\Documents"');
      }
      opts.roots.push(value);
      i++;
      continue;
    }
    if (arg === '--state-dir') {
      const value = argv[i + 1];
      if (typeof value !== 'string' || value === '') {
        throw new Error('--state-dir expects a directory path. For example: --state-dir "C:\\Users\\YourName\\companion-backups"');
      }
      opts.stateDir = value;
      i++;
      continue;
    }
    if (arg === '--allow-search') {
      opts.allowSearch = true;
      continue;
    }
    if (arg === '--search-url') {
      const value = argv[i + 1];
      if (typeof value !== 'string' || value === '') {
        throw new Error('--search-url expects an http(s) URL. For example: --search-url "http://127.0.0.1:8888/search?format=json"');
      }
      opts.searchUrl = value;
      i++;
      continue;
    }
    throw new Error('Unknown option: ' + arg);
  }
  return opts;
}

async function main(argv) {
  if (nodeMajor() < 22) {
    process.stderr.write('The Agentaus IDE companion requires Node.js 22 or newer (this is Node ' + (process.version || 'unknown') + '). Install Node.js 22+ from https://nodejs.org/en/download and restart the IDE.\n');
    process.exit(1);
  }
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stderr.write(helpText() + '\n');
    return;
  }
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stderr.write(helpText() + '\n');
    return;
  }
  const server = await createIdeServer({
    roots: opts.roots,
    stateDir: opts.stateDir,
    allowSearch: opts.allowSearch,
    searchUrl: opts.searchUrl
  });
  let chain = Promise.resolve();
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    chain = chain.then(() => Promise.resolve(server.handle(line)).then((reply) => {
      if (reply) process.stdout.write(JSON.stringify(reply) + '\n');
    }));
  });
  rl.on('close', () => {
    chain
      .then(() => {
        server.close();
        /* Do not call process.exit here: it skips flushing stdout, so a large
         * agentaus_read reply still buffered in the pipe would be truncated.
         * Setting the exit code lets Node drain stdout and then exit normally. */
        process.exitCode = 0;
      })
      .catch((error) => {
        server.close();
        process.stderr.write('Unexpected IDE companion error: ' + String((error && error.message) || error) + '\n');
        process.exitCode = 1;
      });
  });
  process.once('SIGINT', () => process.exit(0));
  process.once('SIGTERM', () => process.exit(0));
}

export {
  createIdeServer,
  parseNodeMajor,
  nodeMajor,
  TOOL_SPECS,
  PROTOCOL_VERSION
};

/* Run directly?  `node ide/mcp-server.mjs --root ...` starts the IDE companion
 * so the IDE can launch it.  When the module is imported by the tests, only the
 * exports are used. */
const directModule =
  typeof process.argv[1] === 'string' &&
  nodePath.resolve(process.argv[1]) === nodePath.resolve(fileURLToPath(import.meta.url));

if (directModule) {
  main(process.argv).catch((error) => {
    process.stderr.write(String((error && error.message) || error) + '\n');
    process.exit(1);
  });
}
