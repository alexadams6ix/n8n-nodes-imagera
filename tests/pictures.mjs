// Opens the node in the n8n editor and takes pictures of it. Needs playwright-core and Chrome.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';

import { KEY } from './api.mjs';
import { api, env } from './setup.mjs';

const { chromium } = createRequire(`${process.env.GLOBAL_MODULES}/`)('playwright-core');
const address = 'http://localhost:5678';
const server = spawn('n8n', ['start'], {
	env: { ...env, N8N_SECURE_COOKIE: 'false', N8N_PERSONALIZATION_ENABLED: 'false', N8N_VERSION_NOTIFICATIONS_ENABLED: 'false', N8N_TEMPLATES_ENABLED: 'false' },
	stdio: 'inherit',
});
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
for (let i = 0; i < 90; i++) {
	if ((await fetch(`${address}/healthz/readiness`).catch(() => ({}))).ok) break;
	await pause(1000);
}

const browser = await chromium.launch({ channel: 'chrome' });
try {
	mkdirSync('pictures', { recursive: true });
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
	const person = { email: 'test@example.com', firstName: 'Test', lastName: 'Person', password: 'Only-For-This-Test-1' };
	const setup = await context.request.post(`${address}/rest/owner/setup`, { data: person });
	assert.ok(setup.ok(), await setup.text());

	const check = async (apiKey) => {
		const data = { credentials: { id: '', name: 'Imagera test', type: 'imageraApi', data: { apiKey, baseUrl: api.origin } } };
		return (await (await context.request.post(`${address}/rest/credentials/test`, { data })).json()).data;
	};
	assert.equal((await check(KEY)).status, 'OK');
	assert.equal((await check('wrong')).status, 'Error');

	const page = await context.newPage();
	const shot = (name) => page.screenshot({ path: `pictures/${name}.png` });
	await page.goto(`${address}/workflow/imageraTest`);
	const picture = page.locator('[data-test-id="canvas-node"][data-node-name="Picture"]');
	await picture.waitFor({ timeout: 60_000 });
	await pause(2000);
	await shot('1-workflow');
	await picture.dblclick();
	await pause(4000);
	await shot('2-node');
	await page.locator('[data-test-id="resource-locator-model"] input').last().click();
	await pause(3000);
	await shot('3-models');
	await page.keyboard.press('Escape');
} finally {
	await browser.close();
	server.kill();
	api.stop();
}
console.log('ok: pictures taken, the credential check knows a right key from a wrong one');
