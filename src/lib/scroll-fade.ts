/**
 * Progressive-enhancement fallback for `.fs-scroll-fade` when CSS
 * `animation-timeline: scroll()` is unsupported. Toggles `fs-more-start` and
 * `fs-more-end` classes using IntersectionObserver on the first/last children.
 */
export function scrollFade(node: HTMLElement) {
	if (typeof window === 'undefined' || typeof CSS === 'undefined') {
		return {};
	}
	if (CSS.supports('animation-timeline', 'scroll(self inline)')) {
		return {};
	}

	const first = node.firstElementChild;
	const last = node.lastElementChild;
	if (!first || !last) return {};

	const observer = new IntersectionObserver(
		(entries) => {
			for (const { target, intersectionRatio } of entries) {
				if (target === first) {
					node.classList.toggle('fs-more-start', intersectionRatio < 1 && node.scrollLeft > 1);
				}
				if (target === last) {
					node.classList.toggle(
						'fs-more-end',
						intersectionRatio < 1 && node.scrollLeft + node.clientWidth < node.scrollWidth - 1
					);
				}
			}
		},
		{ root: node, threshold: 1, rootMargin: '1px' }
	);

	observer.observe(first);
	observer.observe(last);

	return {
		destroy() {
			observer.disconnect();
		}
	};
}
