import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const HOME = os.homedir();
const PORT = 8876;
const TASKS_DIR = path.join(HOME, ".pi", "browser-learned-tasks");

function slugify(value) {
	return value
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 80);
}

function sendJson(res, status, payload) {
	res.writeHead(status, {
		"content-type": "application/json",
		"access-control-allow-origin": "*",
		"access-control-allow-methods": "GET,POST,OPTIONS",
		"access-control-allow-headers": "content-type",
	});
	res.end(JSON.stringify(payload));
}

function readBody(req) {
	return new Promise((resolve, reject) => {
		let data = "";
		req.on("data", (chunk) => {
			data += chunk;
			if (data.length > 1024 * 1024 * 2) {
				reject(new Error("Body too large"));
			}
		});
		req.on("end", () => resolve(data));
		req.on("error", reject);
	});
}

function listTasks() {
	if (!fs.existsSync(TASKS_DIR)) return [];
	return fs
		.readdirSync(TASKS_DIR)
		.filter((file) => file.endsWith(".json"))
		.map((file) => JSON.parse(fs.readFileSync(path.join(TASKS_DIR, file), "utf8")))
		.sort((a, b) => b.recordedAt.localeCompare(a.recordedAt));
}

function saveTask(task) {
	fs.mkdirSync(TASKS_DIR, { recursive: true });
	const slug = slugify(task.name || "browser-task") || `browser-task-${Date.now()}`;
	const normalized = {
		name: task.name || slug,
		slug,
		recordedAt: task.recordedAt || new Date().toISOString(),
		startUrl: task.startUrl || "",
		steps: Array.isArray(task.steps) ? task.steps : [],
		source: "chrome-sidebar",
	};
	fs.writeFileSync(path.join(TASKS_DIR, `${slug}.json`), JSON.stringify(normalized, null, 2) + "\n", "utf8");
	return normalized;
}

const server = http.createServer(async (req, res) => {
	try {
		if (!req.url) {
			sendJson(res, 400, { error: "Missing URL" });
			return;
		}
		const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
		if (req.method === "OPTIONS") {
			sendJson(res, 204, {});
			return;
		}
		if (req.method === "GET" && url.pathname === "/health") {
			sendJson(res, 200, { ok: true });
			return;
		}
		if (req.method === "GET" && url.pathname === "/tasks") {
			sendJson(res, 200, listTasks());
			return;
		}
		if (req.method === "POST" && url.pathname === "/tasks") {
			const raw = await readBody(req);
			const payload = JSON.parse(raw);
			const task = saveTask(payload);
			sendJson(res, 200, { ok: true, task });
			return;
		}
		sendJson(res, 404, { error: "Not found" });
	} catch (error) {
		sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
	}
});

server.listen(PORT, "127.0.0.1");
