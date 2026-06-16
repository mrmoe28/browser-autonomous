function selectorFor(el) {
	if (!(el instanceof Element)) return "";
	if (el.id) return `#${CSS.escape(el.id)}`;
	const parts = [];
	let current = el;
	while (current && current.nodeType === Node.ELEMENT_NODE && current.tagName.toLowerCase() !== "html") {
		let part = current.tagName.toLowerCase();
		if (current.classList.length > 0) {
			part += "." + Array.from(current.classList).slice(0, 2).map((name) => CSS.escape(name)).join(".");
		}
		const parent = current.parentElement;
		if (parent) {
			const siblings = Array.from(parent.children).filter((child) => child.tagName === current.tagName);
			if (siblings.length > 1) {
				part += `:nth-of-type(${siblings.indexOf(current) + 1})`;
			}
		}
		parts.unshift(part);
		current = current.parentElement;
	}
	return parts.join(" > ");
}

function shortText(value) {
	return (value || "").replace(/\s+/g, " ").trim().slice(0, 140);
}

function sendEvent(event) {
	chrome.runtime.sendMessage({ type: "recordEvent", event }).catch(() => undefined);
}

document.addEventListener(
	"click",
	(event) => {
		const target = event.target;
		if (!(target instanceof Element)) return;
		sendEvent({
			kind: "click",
			selector: selectorFor(target),
			text: shortText(target.textContent || target.getAttribute("aria-label") || target.getAttribute("title") || ""),
			url: location.href,
			timestamp: new Date().toISOString(),
		});
	},
	true,
);

document.addEventListener(
	"change",
	(event) => {
		const target = event.target;
		if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement)) return;
		sendEvent({
			kind: "input",
			selector: selectorFor(target),
			value: target.type === "password" ? "[password]" : target.value,
			inputType: target.type || target.tagName.toLowerCase(),
			url: location.href,
			timestamp: new Date().toISOString(),
		});
	},
	true,
);

document.addEventListener(
	"submit",
	(event) => {
		const target = event.target;
		if (!(target instanceof HTMLFormElement)) return;
		sendEvent({
			kind: "submit",
			selector: selectorFor(target),
			url: location.href,
			timestamp: new Date().toISOString(),
		});
	},
	true,
);
