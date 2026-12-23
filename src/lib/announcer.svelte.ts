let politeMessage = $state('');
let assertiveMessage = $state('');

let politeTimer: ReturnType<typeof setTimeout> | null = null;
let assertiveTimer: ReturnType<typeof setTimeout> | null = null;

const ANNOUNCE_DELAY_MS = 20;

export const announcer = {
	get polite(): string {
		return politeMessage;
	},
	get assertive(): string {
		return assertiveMessage;
	}
};

export function announcePolite(message: string): void {
	const text = message.trim();
	if (!text) return;

	if (politeTimer !== null) {
		clearTimeout(politeTimer);
		politeTimer = null;
	}

	politeMessage = '';
	politeTimer = setTimeout(() => {
		politeMessage = text;
		politeTimer = null;
	}, ANNOUNCE_DELAY_MS);
}

export function announceAssertive(message: string): void {
	const text = message.trim();
	if (!text) return;

	if (assertiveTimer !== null) {
		clearTimeout(assertiveTimer);
		assertiveTimer = null;
	}

	assertiveMessage = '';
	assertiveTimer = setTimeout(() => {
		assertiveMessage = text;
		assertiveTimer = null;
	}, ANNOUNCE_DELAY_MS);
}

export function resetAnnouncer(): void {
	if (politeTimer !== null) {
		clearTimeout(politeTimer);
		politeTimer = null;
	}
	if (assertiveTimer !== null) {
		clearTimeout(assertiveTimer);
		assertiveTimer = null;
	}
	politeMessage = '';
	assertiveMessage = '';
}
