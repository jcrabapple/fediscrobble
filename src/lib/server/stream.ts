export interface PublicListenEvent {
	id: string;
	track: string;
	artist: string;
	album: string;
	cover_url: string | null;
	listened_at: string;
	source: string;
	actor: {
		handle: string;
		display_name: string;
		uri: string;
	};
}

type StreamListener = (event: PublicListenEvent) => void;
const listeners = new Set<StreamListener>();

export function getStreamSubscriberCount(): number {
	return listeners.size;
}

export function subscribePublicListens(listener: StreamListener): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function publishPublicListen(event: PublicListenEvent): void {
	for (const listener of listeners) {
		try {
			listener(event);
		} catch {
			// Isolate misbehaving subscriber
		}
	}
}
