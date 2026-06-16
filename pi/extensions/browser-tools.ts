import * as fs from "node:fs";
import * as path from "node:path";
import { spawn } from "node:child_process";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const HOME = process.env.HOME ?? "/home/mrmoe28";
const CHROME_BIN = "/usr/bin/google-chrome-stable";
const CDP_PORT = 9222;
const CDP_BASE = `http://127.0.0.1:${CDP_PORT}`;
const CHROME_PROFILE_DIR = path.join(HOME, ".config", "google-chrome");
const CHROME_EXTENSION_DIR = path.join(HOME, ".pi", "browser-sidebar-extension");
const DEFAULT_SCREENSHOT = path.join(HOME, "Pictures", "pi-browser.png");
const CONTROL_STATE_FILE = path.join(HOME, ".pi", "browser-control-state.json");
const SERVER_SCRIPT = path.join(HOME, ".pi", "browser-task-learner", "server.mjs");
const SERVER_LOG = "/tmp/pi-browser-task-learner.log";
const SERVER_PORT = 8876;
const SERVER_BASE = `http://127.0.0.1:${SERVER_PORT}`;
const LEARNED_TASKS_DIR = path.join(HOME, ".pi", "browser-learned-tasks");

const OPEN_PARAMS = Type.Object({
	url: Type.String({ description: "The URL to open." }),
	newTab: Type.Optional(Type.Boolean({ description: "Open in a new tab instead of reusing the current controlled tab." })),
});

const CLICK_PARAMS = Type.Object({
	selector: Type.String({ description: "CSS selector for the element to click." }),
});

const TYPE_PARAMS = Type.Object({
	selector: Type.String({ description: "CSS selector for the input or editable element." }),
	text: Type.String({ description: "Text to type into the element." }),
	submit: Type.Optional(Type.Boolean({ description: "Press Enter after typing." })),
});

const WAIT_PARAMS = Type.Object({
	selector: Type.Optional(Type.String({ description: "Wait until this CSS selector exists." })),
	text: Type.Optional(Type.String({ description: "Wait until the page body contains this text." })),
	timeoutMs: Type.Optional(Type.Number({ description: "Maximum wait time in milliseconds.", minimum: 100, maximum: 30000 })),
});

const SHOT_PARAMS = Type.Object({
	path: Type.Optional(Type.String({ description: "Destination path for the screenshot PNG." })),
	fullPage: Type.Optional(Type.Boolean({ description: "Capture the full page instead of only the current viewport." })),
});

const EMPTY_PARAMS = Type.Object({});

const TASK_ID_PARAMS = Type.Object({
	name: Type.String({ description: "Task name or slug saved from the Chrome learner sidebar." }),
});

type Json = Record<string, unknown>;
type ControlMode = "agent" | "user";

interface BrowserSession {
	targetId: string;
}

interface LearnedStep {
	kind: "navigate" | "click" | "input" | "submit";
	selector?: string;
	url?: string;
	text?: string;
	value?: string;
	inputType?: string;
	title?: string;
	timestamp?: string;
}

interface LearnedTask {
	name: string;
	slug: string;
	recordedAt: string;
	startUrl: string;
	steps: LearnedStep[];
	source?: string;
}

class CdpClient {
	private ws: WebSocket;
	private nextId = 1;
	private pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();

	constructor(ws: WebSocket) {
		this.ws = ws;
		this.ws.addEventListener("message", (event) => {
			const payload = JSON.parse(String(event.data)) as { id?: number; result?: unknown; error?: { message?: string } };
			if (!payload.id) return;
			const pending = this.pending.get(payload.id);
			if (!pending) return;
			this.pending.delete(payload.id);
			if (payload.error) {
				pending.reject(new Error(payload.error.message || "CDP request failed"));
				return;
			}
			pending.resolve(payload.result);
		});
		this.ws.addEventListener("error", () => {
			for (const [id, pending] of this.pending) {
				this.pending.delete(id);
				pending.reject(new Error("CDP websocket error"));
			}
		});
	}

	static async connect(url: string): Promise<CdpClient> {
		const ws = new WebSocket(url);
		await new Promise<void>((resolve, reject) => {
			ws.addEventListener("open", () => resolve(), { once: true });
			ws.addEventListener("error", () => reject(new Error("Unable to open CDP websocket")), { once: true });
		});
		return new CdpClient(ws);
	}

	send(method: string, params?: Json, sessionId?: string): Promise<any> {
		const id = this.nextId++;
		const message: Json = { id, method };
		if (params) message.params = params;
		if (sessionId) message.sessionId = sessionId;
		this.ws.send(JSON.stringify(message));
		return new Promise((resolve, reject) => {
			this.pending.set(id, { resolve, reject });
		});
	}

	close(): void {
		this.ws.close();
	}
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function slugify(value: string): string {
	return value
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 80);
}

function readControlMode(): ControlMode {
	try {
		const raw = fs.readFileSync(CONTROL_STATE_FILE, "utf8");
		const parsed = JSON.parse(raw) as { mode?: ControlMode };
		return parsed.mode === "user" ? "user" : "agent";
	} catch {
		return "agent";
	}
}

function writeControlMode(mode: ControlMode): void {
	fs.mkdirSync(path.dirname(CONTROL_STATE_FILE), { recursive: true });
	fs.writeFileSync(CONTROL_STATE_FILE, JSON.stringify({ mode }, null, 2) + "\n", "utf8");
}

function controlBlockMessage(): string {
	return "Browser is in user takeover mode. Wait for the user to return control before using browser automation tools.";
}

async function fetchJson(url: string, init?: RequestInit): Promise<any> {
	const response = await fetch(url, init);
	if (!response.ok) {
		throw new Error(`HTTP ${response.status} from ${url}`);
	}
	return response.json();
}

async function isServerReady(): Promise<boolean> {
	try {
		const payload = await fetchJson(`${SERVER_BASE}/health`);
		return payload?.ok === true;
	} catch {
		return false;
	}
}

async function ensureLearnerServer(): Promise<void> {
	if (await isServerReady()) return;
	fs.mkdirSync(path.dirname(SERVER_SCRIPT), { recursive: true });
	fs.closeSync(fs.openSync(SERVER_LOG, "a"));
	const child = spawn(process.execPath, [SERVER_SCRIPT], {
		detached: true,
		stdio: ["ignore", fs.openSync(SERVER_LOG, "a"), fs.openSync(SERVER_LOG, "a")],
		env: process.env,
	});
	child.unref();
	for (let i = 0; i < 40; i++) {
		if (await isServerReady()) return;
		await sleep(250);
	}
	throw new Error(`Learner server did not come up on port ${SERVER_PORT}.`);
}

async function isChromeReady(): Promise<boolean> {
	try {
		await fetchJson(`${CDP_BASE}/json/version`);
		return true;
	} catch {
		return false;
	}
}

async function ensureChrome(): Promise<void> {
	if (await isChromeReady()) return;
	fs.mkdirSync(CHROME_PROFILE_DIR, { recursive: true });
	const child = spawn(
		CHROME_BIN,
		[
			"--no-sandbox",
			`--remote-debugging-port=${CDP_PORT}`,
			`--user-data-dir=${CHROME_PROFILE_DIR}`,
			`--disable-extensions-except=${CHROME_EXTENSION_DIR}`,
			`--load-extension=${CHROME_EXTENSION_DIR}`,
			"--no-first-run",
			"--no-default-browser-check",
			"about:blank",
		],
		{
			detached: true,
			stdio: "ignore",
			env: {
				...process.env,
				DISPLAY: process.env.DISPLAY || ":0",
				XAUTHORITY: process.env.XAUTHORITY || path.join(HOME, ".Xauthority"),
			},
		},
	);
	child.unref();
	for (let i = 0; i < 50; i++) {
		if (await isChromeReady()) return;
		await sleep(250);
	}
	throw new Error(`Chrome CDP endpoint did not come up on port ${CDP_PORT}.`);
}

async function ensureBrowserInfrastructure(): Promise<void> {
	await ensureLearnerServer();
	await ensureChrome();
}

async function getVersionInfo(): Promise<{ webSocketDebuggerUrl: string }> {
	return fetchJson(`${CDP_BASE}/json/version`);
}

async function listTargets(): Promise<Array<{ id: string; type: string; title: string; url: string }>> {
	return fetchJson(`${CDP_BASE}/json/list`);
}

async function createTarget(url: string): Promise<{ id: string; url: string; title: string }> {
	return fetchJson(`${CDP_BASE}/json/new?${encodeURIComponent(url)}`, { method: "PUT" });
}

async function getPageTarget(preferredTargetId?: string): Promise<{ id: string; url: string; title: string }> {
	const targets = (await listTargets()).filter((target) => target.type === "page");
	if (preferredTargetId) {
		const matched = targets.find((target) => target.id === preferredTargetId);
		if (matched) return matched;
	}
	const usable = targets.find((target) => !target.url.startsWith("chrome://newtab")) ?? targets[0];
	if (!usable) {
		const created = await createTarget("about:blank");
		return { id: created.id, url: created.url, title: created.title };
	}
	return usable;
}

async function withPageSession<T>(session: BrowserSession | undefined, fn: (client: CdpClient, sessionId: string, targetId: string) => Promise<T>): Promise<{ result: T; session: BrowserSession }> {
	await ensureBrowserInfrastructure();
	const version = await getVersionInfo();
	const target = await getPageTarget(session?.targetId);
	const client = await CdpClient.connect(version.webSocketDebuggerUrl);
	try {
		const attached = await client.send("Target.attachToTarget", { targetId: target.id, flatten: true });
		const sessionId = attached.sessionId as string;
		await client.send("Target.activateTarget", { targetId: target.id });
		await client.send("Page.enable", {}, sessionId);
		await client.send("Runtime.enable", {}, sessionId);
		await client.send("Page.bringToFront", {}, sessionId);
		const result = await fn(client, sessionId, target.id);
		return { result, session: { targetId: target.id } };
	} finally {
		client.close();
	}
}

function jsString(value: string): string {
	return JSON.stringify(value);
}

function resolveTaskPath(identifier: string): string | null {
	const exactSlug = slugify(identifier);
	const direct = path.join(LEARNED_TASKS_DIR, `${exactSlug}.json`);
	if (fs.existsSync(direct)) return direct;
	if (!fs.existsSync(LEARNED_TASKS_DIR)) return null;
	const files = fs.readdirSync(LEARNED_TASKS_DIR).filter((file) => file.endsWith(".json"));
	for (const file of files) {
		const raw = fs.readFileSync(path.join(LEARNED_TASKS_DIR, file), "utf8");
		const task = JSON.parse(raw) as LearnedTask;
		if (task.name.toLowerCase() === identifier.toLowerCase()) {
			return path.join(LEARNED_TASKS_DIR, file);
		}
	}
	return null;
}

function listLearnedTasks(): LearnedTask[] {
	if (!fs.existsSync(LEARNED_TASKS_DIR)) return [];
	return fs
		.readdirSync(LEARNED_TASKS_DIR)
		.filter((file) => file.endsWith(".json"))
		.map((file) => JSON.parse(fs.readFileSync(path.join(LEARNED_TASKS_DIR, file), "utf8")) as LearnedTask)
		.sort((a, b) => b.recordedAt.localeCompare(a.recordedAt));
}

function loadLearnedTask(identifier: string): LearnedTask {
	const taskPath = resolveTaskPath(identifier);
	if (!taskPath) {
		throw new Error(`No learned task found for "${identifier}".`);
	}
	return JSON.parse(fs.readFileSync(taskPath, "utf8")) as LearnedTask;
}

async function waitForReadyState(currentSession: BrowserSession | undefined): Promise<BrowserSession> {
	const { session } = await withPageSession(currentSession, async (client, sessionId) => {
		for (let i = 0; i < 80; i++) {
			const evaluation = await client.send(
				"Runtime.evaluate",
				{
					returnByValue: true,
					expression: "document.readyState",
				},
				sessionId,
			);
			if (evaluation.result.value === "complete" || evaluation.result.value === "interactive") {
				return;
			}
			await sleep(250);
		}
	});
	return session;
}

async function openUrl(url: string): Promise<BrowserSession> {
	await ensureBrowserInfrastructure();
	const created = await createTarget(url);
	return { targetId: created.id };
}

async function navigateCurrent(session: BrowserSession | undefined, url: string): Promise<BrowserSession> {
	const { session: next } = await withPageSession(session, async (client, sessionId) => {
		await client.send("Page.navigate", { url }, sessionId);
	});
	return waitForReadyState(next);
}

async function replayLearnedTask(task: LearnedTask, current: BrowserSession | undefined): Promise<{ session: BrowserSession; summary: string }> {
	let session = await openUrl(task.startUrl);
	session = await waitForReadyState(session);
	let executed = 0;
	for (const step of task.steps) {
		if (step.kind === "navigate" && step.url) {
			session = await navigateCurrent(session, step.url);
			executed += 1;
			continue;
		}
		if (step.kind === "click" && step.selector) {
			const { session: next } = await withPageSession(session, async (client, sessionId) => {
				await client.send(
					"Runtime.evaluate",
					{
						expression: `(() => {
							const el = document.querySelector(${jsString(step.selector)});
							if (!el) throw new Error("No element matched selector");
							if (!(el instanceof HTMLElement)) throw new Error("Matched node is not an HTMLElement");
							el.scrollIntoView({ block: "center", inline: "center" });
							el.click();
						})()`,
						awaitPromise: true,
					},
					sessionId,
				);
			});
			session = next;
			executed += 1;
			await sleep(500);
			continue;
		}
		if (step.kind === "input" && step.selector) {
			const { session: next } = await withPageSession(session, async (client, sessionId) => {
				await client.send(
					"Runtime.evaluate",
					{
						expression: `(() => {
							const el = document.querySelector(${jsString(step.selector)});
							if (!el) throw new Error("No element matched selector");
							const value = ${jsString(step.value ?? "")};
							if (value === "[password]") {
								throw new Error("This learned task includes a password field placeholder. Enter it manually during takeover.");
							}
							if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
								el.focus();
								el.value = value;
								el.dispatchEvent(new Event('input', { bubbles: true }));
								el.dispatchEvent(new Event('change', { bubbles: true }));
								return;
							}
							if (el instanceof HTMLElement && el.isContentEditable) {
								el.focus();
								el.textContent = value;
								el.dispatchEvent(new Event('input', { bubbles: true }));
								return;
							}
							throw new Error("Matched element is not editable");
						})()`,
						awaitPromise: true,
					},
					sessionId,
				);
			});
			session = next;
			executed += 1;
			continue;
		}
		if (step.kind === "submit" && step.selector) {
			const { session: next } = await withPageSession(session, async (client, sessionId) => {
				await client.send(
					"Runtime.evaluate",
					{
						expression: `(() => {
							const el = document.querySelector(${jsString(step.selector)});
							if (!el) throw new Error("No element matched selector");
							if (el instanceof HTMLFormElement) {
								el.requestSubmit();
								return;
							}
							if (el instanceof HTMLElement) {
								el.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
								return;
							}
							throw new Error("Matched node is not submittable");
						})()`,
						awaitPromise: true,
					},
					sessionId,
				);
			});
			session = next;
			executed += 1;
			await sleep(500);
		}
	}
	return { session, summary: `Replayed ${executed} recorded steps from "${task.name}".` };
}

export default function browserToolsExtension(pi: ExtensionAPI) {
	let current: BrowserSession | undefined;
	writeControlMode(readControlMode());

	pi.on("before_agent_start", async (event) => ({
		systemPrompt:
			event.systemPrompt +
			"\n\n## Browser Tools\n\nUse the browser_* tools for real Chrome interaction. The automation browser is headed and visible. The user can take over manually and later return control. Learned workflows saved from the Chrome sidebar are available through `browser_list_learned_tasks`, `browser_get_learned_task`, and `browser_run_learned_task`.",
	}));

	pi.registerTool({
		name: "browser_takeover",
		label: "Browser Takeover",
		description: "Hand browser control to the user. Browser action tools should stop until control is returned.",
		promptSnippet: "Hand browser control to the user",
		promptGuidelines: ["Use this immediately when the user wants to drive the browser manually."],
		parameters: EMPTY_PARAMS,
		executionMode: "sequential",
		async execute() {
			writeControlMode("user");
			return { content: [{ type: "text", text: "Browser control handed to the user." }] };
		},
	});

	pi.registerTool({
		name: "browser_return_control",
		label: "Browser Return Control",
		description: "Return browser control to the agent after the user is done interacting manually.",
		promptSnippet: "Resume browser automation",
		promptGuidelines: ["Use this when the user says to continue controlling the browser."],
		parameters: EMPTY_PARAMS,
		executionMode: "sequential",
		async execute() {
			writeControlMode("agent");
			return { content: [{ type: "text", text: "Browser control returned to the agent." }] };
		},
	});

	pi.registerTool({
		name: "browser_open",
		label: "Browser Open",
		description: "Open a URL in the dedicated controlled Chrome browser and make that tab active.",
		promptSnippet: "Open a real Chrome tab by URL",
		promptGuidelines: ["Use this before other browser tools when the page is not already open."],
		parameters: OPEN_PARAMS,
		executionMode: "sequential",
		async execute(_id, params) {
			try {
				if (readControlMode() === "user") {
					return { content: [{ type: "text", text: controlBlockMessage() }] };
				}
				current = await openUrl(params.url);
				current = await waitForReadyState(current);
				return { content: [{ type: "text", text: `Opened ${params.url}` }] };
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return { content: [{ type: "text", text: `Browser open failed: ${message}` }] };
			}
		},
	});

	pi.registerTool({
		name: "browser_snapshot",
		label: "Browser Snapshot",
		description: "Read the live Chrome page: URL, title, visible text excerpt, forms, and clickable elements.",
		promptSnippet: "Inspect the live browser page",
		promptGuidelines: ["Use this before interacting with an unfamiliar page."],
		parameters: EMPTY_PARAMS,
		executionMode: "sequential",
		async execute() {
			try {
				const { result, session } = await withPageSession(current, async (client, sessionId) => {
					const evaluation = await client.send(
						"Runtime.evaluate",
						{
							returnByValue: true,
							expression: `(() => {
								const visible = (el) => {
									if (!(el instanceof HTMLElement)) return false;
									const style = window.getComputedStyle(el);
									const rect = el.getBoundingClientRect();
									return style.visibility !== "hidden" && style.display !== "none" && rect.width > 0 && rect.height > 0;
								};
								const text = (document.body?.innerText || "").replace(/\\s+/g, " ").trim().slice(0, 4000);
								const clickable = Array.from(document.querySelectorAll('a,button,[role="button"],input[type="submit"]'))
									.filter(visible)
									.slice(0, 30)
									.map((el, i) => ({
										index: i + 1,
										tag: el.tagName.toLowerCase(),
										text: (el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 140),
										selector: el.id ? '#' + el.id : null
									}));
								const fields = Array.from(document.querySelectorAll('input,textarea,select'))
									.filter(visible)
									.slice(0, 30)
									.map((el, i) => ({
										index: i + 1,
										tag: el.tagName.toLowerCase(),
										type: el.getAttribute('type') || '',
										name: el.getAttribute('name') || '',
										placeholder: el.getAttribute('placeholder') || '',
										selector: el.id ? '#' + el.id : null
									}));
								return {
									url: location.href,
									title: document.title,
									text,
									clickable,
									fields
								};
							})()`,
						},
						sessionId,
					);
					return evaluation.result.value;
				});
				current = session;
				return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return { content: [{ type: "text", text: `Browser snapshot failed: ${message}` }] };
			}
		},
	});

	pi.registerTool({
		name: "browser_click",
		label: "Browser Click",
		description: "Click a visible element in the controlled Chrome browser by CSS selector.",
		promptSnippet: "Click a page element by selector",
		promptGuidelines: ["Inspect the page first so selectors are grounded in the live DOM."],
		parameters: CLICK_PARAMS,
		executionMode: "sequential",
		async execute(_id, params) {
			try {
				if (readControlMode() === "user") {
					return { content: [{ type: "text", text: controlBlockMessage() }] };
				}
				const { session } = await withPageSession(current, async (client, sessionId) => {
					await client.send(
						"Runtime.evaluate",
						{
							expression: `(() => {
								const el = document.querySelector(${jsString(params.selector)});
								if (!el) throw new Error("No element matched selector");
								if (!(el instanceof HTMLElement)) throw new Error("Matched node is not an HTMLElement");
								el.scrollIntoView({ block: "center", inline: "center" });
								el.click();
							})()`,
							awaitPromise: true,
						},
						sessionId,
					);
				});
				current = session;
				return { content: [{ type: "text", text: `Clicked ${params.selector}` }] };
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return { content: [{ type: "text", text: `Browser click failed: ${message}` }] };
			}
		},
	});

	pi.registerTool({
		name: "browser_type",
		label: "Browser Type",
		description: "Set text in an input, textarea, select, or contenteditable element in controlled Chrome.",
		promptSnippet: "Type into a page field by selector",
		promptGuidelines: ["Inspect the page first so selectors are grounded in the live DOM."],
		parameters: TYPE_PARAMS,
		executionMode: "sequential",
		async execute(_id, params) {
			try {
				if (readControlMode() === "user") {
					return { content: [{ type: "text", text: controlBlockMessage() }] };
				}
				const { session } = await withPageSession(current, async (client, sessionId) => {
					await client.send(
						"Runtime.evaluate",
						{
							expression: `(() => {
								const el = document.querySelector(${jsString(params.selector)});
								if (!el) throw new Error("No element matched selector");
								const value = ${jsString(params.text)};
								if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
									el.focus();
									el.value = value;
									el.dispatchEvent(new Event('input', { bubbles: true }));
									el.dispatchEvent(new Event('change', { bubbles: true }));
									${params.submit ? "el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));" : ""}
									return;
								}
								if (el instanceof HTMLElement && el.isContentEditable) {
									el.focus();
									el.textContent = value;
									el.dispatchEvent(new Event('input', { bubbles: true }));
									return;
								}
								throw new Error("Matched element is not editable");
							})()`,
							awaitPromise: true,
						},
						sessionId,
					);
				});
				current = session;
				return { content: [{ type: "text", text: `Typed into ${params.selector}` }] };
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return { content: [{ type: "text", text: `Browser type failed: ${message}` }] };
			}
		},
	});

	pi.registerTool({
		name: "browser_wait",
		label: "Browser Wait",
		description: "Wait until a selector appears or page text contains a target string.",
		promptSnippet: "Wait for page state to change",
		promptGuidelines: ["Use this after clicks or navigations instead of guessing timing."],
		parameters: WAIT_PARAMS,
		executionMode: "sequential",
		async execute(_id, params) {
			const timeoutMs = params.timeoutMs ?? 10000;
			const deadline = Date.now() + timeoutMs;
			try {
				if (readControlMode() === "user") {
					return { content: [{ type: "text", text: controlBlockMessage() }] };
				}
				while (Date.now() < deadline) {
					const { result, session } = await withPageSession(current, async (client, sessionId) => {
						const evaluation = await client.send(
							"Runtime.evaluate",
							{
								returnByValue: true,
								expression: `(() => {
									const selector = ${jsString(params.selector ?? "")};
									const text = ${jsString(params.text ?? "")};
									const selectorOk = !selector || !!document.querySelector(selector);
									const textOk = !text || (document.body?.innerText || '').includes(text);
									return selectorOk && textOk;
								})()`,
							},
							sessionId,
						);
						return evaluation.result.value;
					});
					current = session;
					if (result) {
						return { content: [{ type: "text", text: "Condition satisfied." }] };
					}
					await sleep(250);
				}
				return { content: [{ type: "text", text: `Timed out after ${timeoutMs}ms.` }] };
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return { content: [{ type: "text", text: `Browser wait failed: ${message}` }] };
			}
		},
	});

	pi.registerTool({
		name: "browser_screenshot",
		label: "Browser Screenshot",
		description: "Save a PNG screenshot from the live controlled Chrome tab.",
		promptSnippet: "Capture the live browser as a PNG",
		promptGuidelines: ["Use this when the user wants proof of current browser state."],
		parameters: SHOT_PARAMS,
		executionMode: "sequential",
		async execute(_id, params) {
			const screenshotPath = params.path
				? path.isAbsolute(params.path)
					? params.path
					: path.resolve(process.cwd(), params.path)
				: DEFAULT_SCREENSHOT;
			try {
				if (readControlMode() === "user") {
					return { content: [{ type: "text", text: controlBlockMessage() }] };
				}
				fs.mkdirSync(path.dirname(screenshotPath), { recursive: true });
				const { result, session } = await withPageSession(current, async (client, sessionId) => {
					const shot = await client.send(
						"Page.captureScreenshot",
						{
							format: "png",
							captureBeyondViewport: params.fullPage ?? true,
						},
						sessionId,
					);
					return shot.data as string;
				});
				current = session;
				fs.writeFileSync(screenshotPath, Buffer.from(result, "base64"));
				return { content: [{ type: "text", text: `Saved screenshot to ${screenshotPath}` }] };
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return { content: [{ type: "text", text: `Browser screenshot failed: ${message}` }] };
			}
		},
	});

	pi.registerTool({
		name: "browser_list_learned_tasks",
		label: "Browser List Learned Tasks",
		description: "List browser workflows saved from the Chrome Watch/Record/Learn sidebar.",
		promptSnippet: "List learned browser workflows",
		promptGuidelines: ["Use this when the user asks to repeat or inspect a previously learned browser task."],
		parameters: EMPTY_PARAMS,
		executionMode: "sequential",
		async execute() {
			try {
				await ensureLearnerServer();
				const tasks = listLearnedTasks().map((task) => ({
					name: task.name,
					slug: task.slug,
					recordedAt: task.recordedAt,
					startUrl: task.startUrl,
					steps: task.steps.length,
				}));
				return { content: [{ type: "text", text: JSON.stringify(tasks, null, 2) }] };
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return { content: [{ type: "text", text: `Task listing failed: ${message}` }] };
			}
		},
	});

	pi.registerTool({
		name: "browser_get_learned_task",
		label: "Browser Get Learned Task",
		description: "Read one saved browser workflow by task name or slug.",
		promptSnippet: "Inspect one learned browser workflow",
		promptGuidelines: ["Use this before replaying a learned task if you need to inspect or explain it."],
		parameters: TASK_ID_PARAMS,
		executionMode: "sequential",
		async execute(_id, params) {
			try {
				await ensureLearnerServer();
				const task = loadLearnedTask(params.name);
				return { content: [{ type: "text", text: JSON.stringify(task, null, 2) }] };
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return { content: [{ type: "text", text: `Task lookup failed: ${message}` }] };
			}
		},
	});

	pi.registerTool({
		name: "browser_run_learned_task",
		label: "Browser Run Learned Task",
		description: "Replay a saved browser workflow by task name or slug in the controlled Chrome browser.",
		promptSnippet: "Replay a learned browser workflow",
		promptGuidelines: [
			"Use this when the user asks you to repeat a recorded browser task.",
			"Warn the user if the recording includes password placeholders that require manual takeover.",
		],
		parameters: TASK_ID_PARAMS,
		executionMode: "sequential",
		async execute(_id, params) {
			try {
				if (readControlMode() === "user") {
					return { content: [{ type: "text", text: controlBlockMessage() }] };
				}
				await ensureLearnerServer();
				const task = loadLearnedTask(params.name);
				const replay = await replayLearnedTask(task, current);
				current = replay.session;
				return { content: [{ type: "text", text: replay.summary }] };
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return { content: [{ type: "text", text: `Task replay failed: ${message}` }] };
			}
		},
	});
}
