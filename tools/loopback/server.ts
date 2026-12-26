// Serves the loopback spike on this machine only, with the workspace packages from their sources:
// Node strips the types, so nothing has to be built first.
//
// Usage: node tools/loopback/server.ts [port]

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { stripTypeScriptTypes } from 'node:module';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = new URL('../../', import.meta.url);
const SERVED = /^\/(tools\/loopback|packages\/(core|device-bridge)\/src)\/[\w./-]+$/;
const TYPES: Record<string, string> = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.ts': 'text/javascript; charset=utf-8'
};
const port = Number(process.argv[2] ?? 4178);

createServer(async (request, response) => {
	// `URL` resolves any `..`, so what SERVED matches is where the file is.
	const { pathname } = new URL(request.url ?? '/', 'http://localhost');
	if (pathname === '/') {
		response.writeHead(302, { location: '/tools/loopback/index.html' }).end();
		return;
	}
	const type = TYPES[extname(pathname)];
	if (!type || !SERVED.test(pathname)) {
		response.writeHead(404).end();
		return;
	}
	try {
		const text = await readFile(fileURLToPath(new URL(`.${pathname}`, ROOT)), 'utf8');
		const body = extname(pathname) === '.ts' ? stripTypeScriptTypes(text) : text;
		response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }).end(body);
	} catch (error) {
		console.error(`${pathname}: ${String(error)}`);
		response.writeHead(404).end();
	}
}).listen(port, '127.0.0.1', () => {
	console.log(`Open http://localhost:${port}/ in Chrome or Edge`);
});
