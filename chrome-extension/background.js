const DEFAULT_STATE = {
	watching: false,
	recording: false,
	taskName: "",
	startUrl: "",
	startTitle: "",
	steps: [],
	recentEvents: [],
};

async function getState() {
	const stored = await chrome.storage.local.get(DEFAULT_STATE);
	return { ...DEFAULT_STATE, ...stored };
}

async function setState(patch) {
	const state = await getState();
	const next = { ...state, ...patch };
	await chrome.storage.local.set(next);
	await chrome.runtime.sendMessage({ type: "stateChanged", state: next }).catch(() => undefined);
	return next;
}

function normalizeStep(step) {
	return {
		...step,
		timestamp: step.timestamp || new Date().toISOString(),
	};
}

async function appendStep(step) {
	const state = await getState();
	if (!state.watching && !state.recording) return state;
	const normalized = normalizeStep(step);
	const recentEvents = [...state.recentEvents, normalized].slice(-40);
	const steps = state.recording ? [...state.steps, normalized] : state.steps;
	return setState({ recentEvents, steps });
}

async function getActiveTab() {
	const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
	return tab;
}

chrome.runtime.onInstalled.addListener(async () => {
	await chrome.storage.local.set(DEFAULT_STATE);
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
	(async () => {
		if (message?.type === "getState") {
			sendResponse(await getState());
			return;
		}
		if (message?.type === "toggleWatch") {
			const state = await getState();
			sendResponse(await setState({ watching: !state.watching }));
			return;
		}
		if (message?.type === "toggleRecord") {
			const state = await getState();
			if (state.recording) {
				sendResponse(await setState({ recording: false }));
				return;
			}
			const tab = await getActiveTab();
			const startUrl = tab?.url || state.startUrl || "";
			const startTitle = tab?.title || state.startTitle || "";
			const steps = startUrl
				? [{ kind: "navigate", url: startUrl, title: startTitle, timestamp: new Date().toISOString() }]
				: [];
			sendResponse(
				await setState({
					recording: true,
					watching: true,
					steps,
					recentEvents: [],
					startUrl,
					startTitle,
				}),
			);
			return;
		}
		if (message?.type === "setTaskName") {
			sendResponse(await setState({ taskName: message.taskName || "" }));
			return;
		}
		if (message?.type === "clearSteps") {
			sendResponse(await setState({ steps: [], recentEvents: [] }));
			return;
		}
		if (message?.type === "recordEvent") {
			sendResponse(await appendStep(message.event));
			return;
		}
		if (message?.type === "learnTask") {
			const state = await getState();
			const tab = await getActiveTab();
			const payload = {
				name: state.taskName || tab?.title || "browser-task",
				recordedAt: new Date().toISOString(),
				startUrl: state.startUrl || tab?.url || "",
				steps: state.steps,
			};
			const response = await fetch("http://127.0.0.1:8876/tasks", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(payload),
			});
			const result = await response.json();
			if (!response.ok) {
				sendResponse({ ok: false, error: result.error || "Save failed" });
				return;
			}
			await setState({
				recording: false,
				watching: false,
				steps: [],
				recentEvents: [],
				taskName: payload.name,
			});
			sendResponse({ ok: true, task: result.task });
			return;
		}
		sendResponse({ ok: false, error: "Unknown message" });
	})().catch((error) => {
		sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
	});
	return true;
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
	if (changeInfo.status !== "complete") return;
	const state = await getState();
	if (!state.recording) return;
	if (!tab.active) return;
	await appendStep({
		kind: "navigate",
		url: tab.url || "",
		title: tab.title || "",
		tabId,
	});
});
