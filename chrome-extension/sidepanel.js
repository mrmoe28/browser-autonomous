const watchBtn = document.getElementById("watchBtn");
const recordBtn = document.getElementById("recordBtn");
const learnBtn = document.getElementById("learnBtn");
const clearBtn = document.getElementById("clearBtn");
const statusLine = document.getElementById("statusLine");
const countLine = document.getElementById("countLine");
const stepsList = document.getElementById("stepsList");
const taskName = document.getElementById("taskName");

async function send(type, payload = {}) {
	return chrome.runtime.sendMessage({ type, ...payload });
}

function describeStep(step) {
	if (step.kind === "navigate") return `Navigate to ${step.url || "(unknown url)"}`;
	if (step.kind === "click") return `Click ${step.selector || "(unknown selector)"} ${step.text ? `- ${step.text}` : ""}`;
	if (step.kind === "input") return `Type ${step.value || ""} into ${step.selector || "(unknown selector)"}`;
	if (step.kind === "submit") return `Submit ${step.selector || "(unknown selector)"}`;
	return JSON.stringify(step);
}

function render(state) {
	taskName.value = state.taskName || "";
	statusLine.textContent = state.recording
		? "Recording live browser actions"
		: state.watching
			? "Watching browser actions"
			: "Idle";
	countLine.textContent = `${state.steps.length} recorded step${state.steps.length === 1 ? "" : "s"}`;
	watchBtn.textContent = state.watching ? "Stop Watch" : "Watch";
	recordBtn.textContent = state.recording ? "Stop" : "Record";
	stepsList.innerHTML = "";
	const visible = state.recording ? state.steps : state.recentEvents;
	for (const step of visible.slice(-20).reverse()) {
		const li = document.createElement("li");
		li.textContent = describeStep(step);
		stepsList.appendChild(li);
	}
}

async function refresh() {
	render(await send("getState"));
}

watchBtn.addEventListener("click", async () => {
	render(await send("toggleWatch"));
});

recordBtn.addEventListener("click", async () => {
	await send("setTaskName", { taskName: taskName.value.trim() });
	render(await send("toggleRecord"));
});

learnBtn.addEventListener("click", async () => {
	await send("setTaskName", { taskName: taskName.value.trim() });
	const result = await send("learnTask");
	if (!result.ok) {
		statusLine.textContent = `Learn failed: ${result.error}`;
		return;
	}
	statusLine.textContent = `Learned "${result.task.name}"`;
	await refresh();
});

clearBtn.addEventListener("click", async () => {
	render(await send("clearSteps"));
});

taskName.addEventListener("change", async () => {
	await send("setTaskName", { taskName: taskName.value.trim() });
});

chrome.runtime.onMessage.addListener((message) => {
	if (message?.type === "stateChanged" && message.state) {
		render(message.state);
	}
});

refresh();
