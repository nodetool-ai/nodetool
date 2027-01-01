import { useEffect, useState } from "react";

interface Playback {
	readonly time: number;
	readonly playing: boolean;
	seek(ms: number): void;
	toggle(): void;
	pause(): void;
}

export function usePlayback(duration: number): Playback {
	const [time, setTime] = useState(0);
	const [origin, setOrigin] = useState<number>();
	useEffect(() => {
		if (origin === undefined) {
			return;
		}
		const frame = (now: number) => {
			const next = Math.min(duration, Math.max(0, Math.round(now - origin)));
			setTime(next);
			if (next >= duration) {
				setOrigin(undefined);
			} else {
				request = requestAnimationFrame(frame);
			}
		};
		let request = requestAnimationFrame(frame);
		const pause = () => {
			if (document.hidden) {
				setOrigin(undefined);
			}
		};
		document.addEventListener("visibilitychange", pause);
		return () => {
			cancelAnimationFrame(request);
			document.removeEventListener("visibilitychange", pause);
		};
	}, [origin, duration]);

	const pause = () => setOrigin(undefined);
	return {
		time,
		playing: origin !== undefined,
		pause,
		seek: (ms) => {
			pause();
			setTime(ms);
		},
		toggle: () => {
			if (!duration || origin !== undefined) {
				pause();
				return;
			}
			const start = time >= duration ? 0 : time;
			setTime(start);
			setOrigin(performance.now() - start);
		},
	};
}
