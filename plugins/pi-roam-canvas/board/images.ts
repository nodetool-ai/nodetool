/** Keep references shared only while they are part of this board's live rows. */
export function createBoardImages(load: (mediaId: string) => Promise<string | null>) {
	const sources = new Map<string, Promise<string | null>>();
	function read(mediaId: string, refresh = false) {
		const cached = sources.get(mediaId);
		if (!refresh && cached) {
			return cached;
		}
		const request = load(mediaId);
		sources.set(mediaId, request);
		const forget = () => {
			if (sources.get(mediaId) === request) {
				sources.delete(mediaId);
			}
		};
		void request.then((value) => {
			if (!value) {
				forget();
			}
		}, forget);
		return request;
	}
	function retain(ids: ReadonlySet<string>) {
		for (const id of sources.keys()) {
			if (!ids.has(id)) {
				sources.delete(id);
			}
		}
	}
	return { read, retain };
}
