import { and, asc, desc, eq, lt, or, sql } from 'drizzle-orm';
import { db } from './db';
import { editRules, releases, scrobbles } from './db/schema';
import {
	EditRuleWorkerLease,
	REGEX_EVAL_TIMEOUT_MS,
	REGEX_EVAL_TOTAL_BUDGET_MS,
	type BatchWorkerRule,
	type ReplaceRegexJobItem
} from './edit-rule-worker';
import {
	isReleaseArtworkEligible,
	normalizeAlbumKey,
	normalizeKeyPart,
	normalizeTrackKey,
	resolveReleaseArtwork
} from './metadata';

export type RuleKind = 'exact' | 'regex';
export type RuleTargetField = 'track' | 'artist' | 'album' | 'album_artist';
export type ExtractSourceField = 'track' | 'artist' | 'album' | 'combined';

export const MAX_REGEX_PATTERN_LENGTH = 200;
export const MAX_REGEX_RULES_PER_ACTOR = 50;
export const MAX_EXACT_RULES_PER_ACTOR = 200;
export const MAX_BULK_EDIT_ROWS = 2000;
export const MAX_BULK_EDIT_IDS = 500;
export const MAX_BULK_DELETE_IDS = 200;
export const MAX_SCROBBLE_FIELD_LEN = 300;

const VALID_TARGET_FIELDS = new Set<RuleTargetField>(['track', 'artist', 'album', 'album_artist']);
const VALID_EXTRACT_SOURCES = new Set<ExtractSourceField>(['track', 'artist', 'album', 'combined']);
const VALID_CAPTURE_NAMES = new Set(['artist', 'track', 'album', 'albumArtist']);

export interface EditRuleDto {
	id: string;
	kind: RuleKind;
	name: string;
	enabled: boolean;
	priority: number;
	match_artist: string | null;
	match_track: string | null;
	match_album: string | null;
	regex_pattern: string | null;
	regex_flags: string;
	regex_fields: RuleTargetField[];
	extract_mode: boolean;
	extract_source_field: ExtractSourceField;
	stop_after_match: boolean;
	replace_artist: string | null;
	replace_track: string | null;
	replace_album: string | null;
	replace_album_artist: string | null;
	match_count: number;
	last_matched_at: string | null;
	created_at: string;
	updated_at: string;
}

export interface CreateOrUpdateRuleInput {
	kind?: unknown;
	name?: unknown;
	enabled?: unknown;
	priority?: unknown;
	match_artist?: unknown;
	match_track?: unknown;
	match_album?: unknown;
	regex_pattern?: unknown;
	regex_flags?: unknown;
	regex_fields?: unknown;
	extract_mode?: unknown;
	extract_source_field?: unknown;
	stop_after_match?: unknown;
	replace_artist?: unknown;
	replace_track?: unknown;
	replace_album?: unknown;
	replace_album_artist?: unknown;
}

export interface RuleSampleFields {
	artist: string;
	track: string;
	album: string;
	album_artist: string;
}

export class EditRuleError extends Error {
	readonly status: number;

	constructor(message: string, status = 400) {
		super(message);
		this.name = 'EditRuleError';
		this.status = status;
	}
}

function parseRegexFields(rawJson: string | null | undefined): RuleTargetField[] {
	if (!rawJson) return ['track', 'album'];
	try {
		const parsed = JSON.parse(rawJson) as unknown;
		if (!Array.isArray(parsed)) return ['track', 'album'];
		const out = parsed.filter(
			(f): f is RuleTargetField =>
				typeof f === 'string' && VALID_TARGET_FIELDS.has(f as RuleTargetField)
		);
		return out.length > 0 ? out : ['track', 'album'];
	} catch {
		return ['track', 'album'];
	}
}

function parseExtractSourceField(raw: unknown): ExtractSourceField {
	if (typeof raw === 'string' && VALID_EXTRACT_SOURCES.has(raw as ExtractSourceField)) {
		return raw as ExtractSourceField;
	}
	return 'track';
}

export function ruleRowToDto(row: typeof editRules.$inferSelect): EditRuleDto {
	return {
		id: row.id,
		kind: row.kind === 'exact' ? 'exact' : 'regex',
		name: row.name,
		enabled: Boolean(row.enabled),
		priority: row.priority,
		match_artist: row.matchArtist ?? null,
		match_track: row.matchTrack ?? null,
		match_album: row.matchAlbum ?? null,
		regex_pattern: row.regexPattern ?? null,
		regex_flags: row.regexFlags,
		regex_fields: parseRegexFields(row.regexFieldsJson),
		extract_mode: Boolean(row.extractMode),
		extract_source_field: parseExtractSourceField(row.extractSourceField),
		stop_after_match: Boolean(row.stopAfterMatch),
		replace_artist: row.replaceArtist ?? null,
		replace_track: row.replaceTrack ?? null,
		replace_album: row.replaceAlbum ?? null,
		replace_album_artist: row.replaceAlbumArtist ?? null,
		match_count: row.matchCount,
		last_matched_at: row.lastMatchedAt ? row.lastMatchedAt.toISOString() : null,
		created_at: row.createdAt.toISOString(),
		updated_at: row.updatedAt.toISOString()
	};
}

const MAX_WILDCARD_QUANTIFIERS = 3;
const MAX_REPEATING_QUANTIFIERS = 3;
const MAX_TOTAL_QUANTIFIERS = 5;
const MAX_CONSECUTIVE_REPEATING = 2;
const MAX_ALTERNATIONS = 8;
const MAX_BRACE_REPEAT = 50;

function parseQuantifierAt(
	pattern: string,
	idx: number
): { kind: 'repeating' | 'optional' | 'fixed'; count?: number; endIdx: number } | null {
	const ch = pattern[idx];
	if (ch === '*' || ch === '+') {
		const lazy = pattern[idx + 1] === '?' ? 1 : 0;
		return { kind: 'repeating', endIdx: idx + lazy };
	}
	if (ch === '?') {
		const lazy = pattern[idx + 1] === '?' ? 1 : 0;
		return { kind: 'optional', endIdx: idx + lazy };
	}
	if (ch === '{') {
		const match = /^\{(\d+)(?:,(\d*))?\}/.exec(pattern.slice(idx));
		if (!match) return null;
		const min = Number(match[1]);
		const hasComma = match[2] !== undefined;
		const maxStr = match[2];
		if (
			min > MAX_BRACE_REPEAT ||
			(maxStr !== undefined && maxStr !== '' && Number(maxStr) > MAX_BRACE_REPEAT)
		) {
			throw new EditRuleError(
				`This pattern can take too long to evaluate. Limit brace repetitions to ${MAX_BRACE_REPEAT} or fewer.`,
				400
			);
		}
		const endBase = idx + match[0].length - 1;
		const lazy = pattern[endBase + 1] === '?' ? 1 : 0;
		if (!hasComma) {
			return { kind: 'fixed', count: min, endIdx: endBase + lazy };
		}
		if (maxStr !== '' && Number(maxStr) < min) {
			throw new EditRuleError('Invalid quantifier range in regex pattern.', 400);
		}
		if (maxStr !== '' && Number(maxStr) === min) {
			return { kind: 'fixed', count: min, endIdx: endBase + lazy };
		}
		if (min === 0 && maxStr === '1') {
			return { kind: 'optional', endIdx: endBase + lazy };
		}
		return { kind: 'repeating', endIdx: endBase + lazy };
	}
	return null;
}

function isWildcardCharClass(body: string): boolean {
	if (body.startsWith('^')) {
		return true;
	}
	let hasLowerS = false;
	let hasUpperS = false;
	let hasLowerD = false;
	let hasUpperD = false;
	let hasLowerW = false;
	let hasUpperW = false;
	let hasLowerP = false;
	let hasUpperP = false;
	let hasAnyProp = false;

	type ClassToken = { type: 'char'; cp: number; isUnescapedDash?: boolean } | { type: 'other' };
	const tokens: ClassToken[] = [];

	for (let j = 0; j < body.length; j += 1) {
		const c = body[j];
		if (c === '\\') {
			const next = body[j + 1];
			if (next === undefined) break;
			if (next === 's') {
				hasLowerS = true;
				tokens.push({ type: 'other' });
				j += 1;
			} else if (next === 'S') {
				hasUpperS = true;
				tokens.push({ type: 'other' });
				j += 1;
			} else if (next === 'd') {
				hasLowerD = true;
				tokens.push({ type: 'other' });
				j += 1;
			} else if (next === 'D') {
				hasUpperD = true;
				tokens.push({ type: 'other' });
				j += 1;
			} else if (next === 'w') {
				hasLowerW = true;
				tokens.push({ type: 'other' });
				j += 1;
			} else if (next === 'W') {
				hasUpperW = true;
				tokens.push({ type: 'other' });
				j += 1;
			} else if ((next === 'p' || next === 'P') && body[j + 2] === '{') {
				const closeBrace = body.indexOf('}', j + 3);
				if (closeBrace !== -1) {
					const prop = body.slice(j + 3, closeBrace);
					if (next === 'P') hasUpperP = true;
					else hasLowerP = true;
					if (prop === 'Any' || prop === 'Assigned') hasAnyProp = true;
					j = closeBrace;
				} else {
					j += 1;
				}
				tokens.push({ type: 'other' });
			} else if (next === 'x' && /^[0-9a-fA-F]{2}/.test(body.slice(j + 2, j + 4))) {
				tokens.push({ type: 'char', cp: Number.parseInt(body.slice(j + 2, j + 4), 16) });
				j += 3;
			} else if (next === 'u') {
				const braceMatch =
					body[j + 2] === '{' ? /^\{([0-9a-fA-F]+)\}/.exec(body.slice(j + 2)) : null;
				if (braceMatch) {
					tokens.push({ type: 'char', cp: Number.parseInt(braceMatch[1], 16) });
					j += 1 + braceMatch[0].length;
				} else if (/^[0-9a-fA-F]{4}/.test(body.slice(j + 2, j + 6))) {
					tokens.push({ type: 'char', cp: Number.parseInt(body.slice(j + 2, j + 6), 16) });
					j += 5;
				} else {
					tokens.push({ type: 'other' });
					j += 1;
				}
			} else if (next === '0') {
				tokens.push({ type: 'char', cp: 0 });
				j += 1;
			} else if (next === 't') {
				tokens.push({ type: 'char', cp: 9 });
				j += 1;
			} else if (next === 'n') {
				tokens.push({ type: 'char', cp: 10 });
				j += 1;
			} else if (next === 'r') {
				tokens.push({ type: 'char', cp: 13 });
				j += 1;
			} else {
				tokens.push({ type: 'char', cp: next.codePointAt(0) ?? 0 });
				j += 1;
			}
			continue;
		}
		const cp = body.codePointAt(j) ?? 0;
		tokens.push({ type: 'char', cp, isUnescapedDash: c === '-' });
		if (cp > 0xffff) {
			j += 1;
		}
	}

	if (
		(hasLowerS && hasUpperS) ||
		(hasLowerD && hasUpperD) ||
		(hasLowerW && hasUpperW) ||
		(hasLowerP && hasUpperP) ||
		hasUpperP ||
		hasAnyProp
	) {
		return true;
	}

	for (let k = 0; k + 2 < tokens.length; k += 1) {
		const startTok = tokens[k];
		const dashTok = tokens[k + 1];
		const endTok = tokens[k + 2];
		if (
			startTok.type === 'char' &&
			dashTok.type === 'char' &&
			dashTok.isUnescapedDash &&
			endTok.type === 'char'
		) {
			if (endTok.cp - startTok.cp >= 64) {
				return true;
			}
			k += 2;
		}
	}

	return false;
}

/**
 * Static ReDoS validator: rejects >200 chars, backreferences, lookbehinds,
 * nested quantifiers (e.g. `(a+)+`, `(a+)?`, `(a?)+`), quantified alternation/optional groups
 * (e.g. `(a|aa)+b`, `(a|a?)*b`), consecutive/excessive wildcards and wildcard-equivalent char
 * classes (e.g. `.*.*.*x`, `[\s\S]*a[\s\S]*b[\s\S]*c[\s\S]*x`), whole-pattern quantifier/alternation
 * storms (`a?`x30, `(?:a|a)`x15), and invalid regex syntax BEFORE `new RegExp()` is ever invoked.
 */
export function validateSafeRegexPattern(
	rawPattern: string,
	rawFlags = 'i',
	extractMode = false
): { pattern: string; flags: string } {
	const pattern = rawPattern;
	if (!pattern || !pattern.trim()) {
		throw new EditRuleError('Regex pattern is required.', 400);
	}
	if (pattern.length > MAX_REGEX_PATTERN_LENGTH) {
		throw new EditRuleError(
			`Regex pattern must be ${MAX_REGEX_PATTERN_LENGTH} characters or fewer.`,
			400
		);
	}

	const cleanFlags = [...new Set(rawFlags.trim().split('').filter(Boolean))]
		.filter((ch) => ch === 'i' || ch === 'u')
		.join('');
	if (cleanFlags.length !== [...new Set(rawFlags.trim().split('').filter(Boolean))].length) {
		throw new EditRuleError('Regex flags may only include "i" and "u".', 400);
	}

	// Scan pattern structurally for lookbehinds, backreferences, nested quantifiers,
	// quantified alternation/optional branches, wildcard/class traps, and quantifier budgets.
	interface GroupFrame {
		isLookaround: boolean;
		hasInnerQuantifier: boolean;
		hasAlternation: boolean;
		hasEmptyAlt: boolean;
		lastBranchStartedAt: number;
		lastTokenWasQuantifiable: boolean;
		consecutiveRepeating: number;
		lastAtomWasWildcardQuantifier: boolean;
		atomCount: number;
		singleWildcardAtom: boolean;
		seenSeparator: boolean;
		leadingRepeating: number;
		startsWithWildcardQuantifier: boolean;
	}

	const makeFrame = (lastBranchStartedAt: number, isLookaround = false): GroupFrame => ({
		isLookaround,
		hasInnerQuantifier: false,
		hasAlternation: false,
		hasEmptyAlt: false,
		lastBranchStartedAt,
		lastTokenWasQuantifiable: false,
		consecutiveRepeating: 0,
		lastAtomWasWildcardQuantifier: false,
		atomCount: 0,
		singleWildcardAtom: false,
		seenSeparator: false,
		leadingRepeating: 0,
		startsWithWildcardQuantifier: false
	});

	const stack: GroupFrame[] = [makeFrame(0)];
	let lastAtomWasWildcard = false;
	let wildcardQuantifierCount = 0;
	let repeatingQuantifierCount = 0;
	let totalQuantifierCount = 0;
	let alternationCount = 0;
	const namedGroups: string[] = [];

	const top = () => stack[stack.length - 1];
	const resetStreakIfFixedOrUnquantified = (nextIdx: number) => {
		const nextQ = parseQuantifierAt(pattern, nextIdx);
		if (!nextQ || nextQ.kind === 'fixed') {
			top().consecutiveRepeating = 0;
			top().lastAtomWasWildcardQuantifier = false;
			if (!nextQ || (nextQ.count ?? 0) > 0) {
				top().seenSeparator = true;
			}
		}
	};

	const recordQuantifier = (qKind: 'repeating' | 'optional', isWildcardAtom: boolean) => {
		totalQuantifierCount += 1;
		if (totalQuantifierCount > MAX_TOTAL_QUANTIFIERS) {
			throw new EditRuleError(
				`This pattern can take too long to evaluate. Limit quantified expressions to at most ${MAX_TOTAL_QUANTIFIERS}.`,
				400
			);
		}
		if (qKind === 'repeating') {
			repeatingQuantifierCount += 1;
			if (repeatingQuantifierCount > MAX_REPEATING_QUANTIFIERS) {
				throw new EditRuleError(
					`This pattern can take too long to evaluate. Limit repeating quantifiers (*, +, {m,}) to at most ${MAX_REPEATING_QUANTIFIERS}.`,
					400
				);
			}
			if (isWildcardAtom) {
				wildcardQuantifierCount += 1;
				if (top().lastAtomWasWildcardQuantifier) {
					throw new EditRuleError(
						'This pattern can take too long to evaluate. Remove consecutive wildcard quantifiers such as .*.*.',
						400
					);
				}
				if (wildcardQuantifierCount > MAX_WILDCARD_QUANTIFIERS) {
					throw new EditRuleError(
						`This pattern can take too long to evaluate. Limit wildcard quantifiers (.* / [\\s\\S]*) to at most ${MAX_WILDCARD_QUANTIFIERS}.`,
						400
					);
				}
				top().lastAtomWasWildcardQuantifier = true;
			} else {
				top().lastAtomWasWildcardQuantifier = false;
			}
			top().consecutiveRepeating += 1;
			if (top().consecutiveRepeating > MAX_CONSECUTIVE_REPEATING) {
				throw new EditRuleError(
					'This pattern can take too long to evaluate. Simplify consecutive repeated expressions.',
					400
				);
			}
			if (!top().seenSeparator) {
				top().leadingRepeating += 1;
				if (top().leadingRepeating === 1 && isWildcardAtom) {
					top().startsWithWildcardQuantifier = true;
				}
			}
		}
	};

	for (let i = 0; i < pattern.length; i += 1) {
		const ch = pattern[i];

		if (ch === '\\') {
			const next = pattern[i + 1];
			if (next === undefined) {
				throw new EditRuleError('Trailing backslash in regex pattern.', 400);
			}
			if (/^[1-9]$/.test(next)) {
				throw new EditRuleError('Backreferences (\\1-\\9) are not allowed for safety.', 400);
			}
			if (next === 'k' && pattern[i + 2] === '<') {
				throw new EditRuleError('Named backreferences (\\k<...>) are not allowed for safety.', 400);
			}
			if (next === 'b' || next === 'B') {
				top().lastTokenWasQuantifiable = false;
				lastAtomWasWildcard = false;
				i += 1;
				continue;
			}
			let escapeEnd = i + 1;
			let escapeWildcard = false;
			if ((next === 'p' || next === 'P') && pattern[i + 2] === '{') {
				const closeBrace = pattern.indexOf('}', i + 3);
				if (closeBrace !== -1) {
					const prop = pattern.slice(i + 3, closeBrace);
					escapeWildcard = next === 'P' || prop === 'Any' || prop === 'Assigned';
					escapeEnd = closeBrace;
				}
			} else if (next === 'x' && /^[0-9a-fA-F]{2}/.test(pattern.slice(i + 2, i + 4))) {
				escapeEnd = i + 3;
			} else if (next === 'u') {
				const braceMatch =
					pattern[i + 2] === '{' ? /^\{([0-9a-fA-F]+)\}/.exec(pattern.slice(i + 2)) : null;
				if (braceMatch) {
					escapeEnd = i + 1 + braceMatch[0].length;
				} else if (/^[0-9a-fA-F]{4}/.test(pattern.slice(i + 2, i + 6))) {
					escapeEnd = i + 5;
				}
			}
			top().lastTokenWasQuantifiable = true;
			lastAtomWasWildcard = escapeWildcard;
			top().atomCount += 1;
			top().singleWildcardAtom = escapeWildcard && top().atomCount === 1 && !top().hasAlternation;
			resetStreakIfFixedOrUnquantified(escapeEnd + 1);
			i = escapeEnd;
			continue;
		}

		if (ch === '[') {
			let closeIdx = -1;
			for (let j = i + 1; j < pattern.length; j += 1) {
				if (pattern[j] === '\\') {
					if (j + 1 >= pattern.length) {
						throw new EditRuleError('Trailing backslash in regex pattern.', 400);
					}
					j += 1;
					continue;
				}
				if (pattern[j] === ']') {
					closeIdx = j;
					break;
				}
			}
			if (closeIdx === -1) {
				throw new EditRuleError('Unclosed character class in regex pattern.', 400);
			}
			const classWildcard = isWildcardCharClass(pattern.slice(i + 1, closeIdx));
			top().lastTokenWasQuantifiable = true;
			lastAtomWasWildcard = classWildcard;
			top().atomCount += 1;
			top().singleWildcardAtom = classWildcard && top().atomCount === 1 && !top().hasAlternation;
			resetStreakIfFixedOrUnquantified(closeIdx + 1);
			i = closeIdx;
			continue;
		}

		if (ch === '^' || ch === '$') {
			top().lastTokenWasQuantifiable = false;
			lastAtomWasWildcard = false;
			continue;
		}

		if (ch === '(') {
			lastAtomWasWildcard = false;
			let groupStart = i + 1;
			let isLookaround = false;
			if (pattern[i + 1] === '?') {
				if (pattern[i + 2] === '<' && (pattern[i + 3] === '=' || pattern[i + 3] === '!')) {
					throw new EditRuleError('Lookbehind assertions (?<= / (?<!) are not allowed.', 400);
				}
				if (pattern[i + 2] === '<' && pattern[i + 3] !== '=' && pattern[i + 3] !== '!') {
					const closeName = pattern.indexOf('>', i + 3);
					if (closeName > i + 3) {
						namedGroups.push(pattern.slice(i + 3, closeName));
						i = closeName;
						groupStart = closeName + 1;
					} else {
						i += 1;
						groupStart = i + 1;
					}
				} else if (pattern[i + 2] === '=' || pattern[i + 2] === '!') {
					isLookaround = true;
					i += 2;
					groupStart = i + 1;
				} else if (pattern[i + 2] === ':') {
					i += 2;
					groupStart = i + 1;
				} else {
					i += 1;
					groupStart = i + 1;
				}
			}
			stack.push(makeFrame(groupStart, isLookaround));
			continue;
		}

		if (ch === ')') {
			if (stack.length <= 1) {
				throw new EditRuleError('Unmatched closing parenthesis in regex pattern.', 400);
			}
			const closed = stack.pop()!;
			if (closed.lastBranchStartedAt === i) {
				closed.hasEmptyAlt = true;
			}
			const q = parseQuantifierAt(pattern, i + 1);
			if (q) {
				if (closed.isLookaround && q.kind !== 'fixed') {
					throw new EditRuleError(
						'This pattern can take too long to evaluate. Remove quantifiers on lookaround assertions.',
						400
					);
				}
				if (q.kind === 'repeating') {
					if (closed.hasInnerQuantifier) {
						throw new EditRuleError(
							'This pattern can take too long to evaluate. Simplify repeated groups such as (a+)+.',
							400
						);
					}
					if (closed.hasAlternation) {
						throw new EditRuleError(
							'This pattern can take too long to evaluate. Remove alternation inside repeated groups such as (a|b)+.',
							400
						);
					}
					if (closed.hasEmptyAlt) {
						throw new EditRuleError(
							'This pattern can take too long to evaluate. Remove empty alternatives inside repeated groups.',
							400
						);
					}
					const groupSingleWildcard = !closed.hasInnerQuantifier && closed.singleWildcardAtom;
					recordQuantifier('repeating', groupSingleWildcard);
					top().hasInnerQuantifier = true;
					top().atomCount += 1;
					top().singleWildcardAtom = false;
				} else if (q.kind === 'optional') {
					if (closed.hasInnerQuantifier) {
						throw new EditRuleError(
							'This pattern can take too long to evaluate. Simplify optional groups containing quantified expressions such as (a+)?.',
							400
						);
					}
					if (closed.hasEmptyAlt) {
						throw new EditRuleError(
							'This pattern can take too long to evaluate. Remove empty alternatives inside optional groups.',
							400
						);
					}
					recordQuantifier('optional', false);
					top().hasInnerQuantifier = true;
					top().atomCount += 1;
					top().singleWildcardAtom = false;
				} else {
					if ((q.count ?? 0) > 1) {
						if (closed.hasInnerQuantifier) {
							throw new EditRuleError(
								'This pattern can take too long to evaluate. Simplify repeated groups such as (a+){2}.',
								400
							);
						}
						if (closed.hasAlternation) {
							throw new EditRuleError(
								'This pattern can take too long to evaluate. Remove alternation inside repeated groups such as (a|b){2}.',
								400
							);
						}
						if (closed.hasEmptyAlt) {
							throw new EditRuleError(
								'This pattern can take too long to evaluate. Remove empty alternatives inside repeated groups.',
								400
							);
						}
					}
					if ((q.count ?? 0) > 0) {
						top().consecutiveRepeating = 0;
						top().lastAtomWasWildcardQuantifier = false;
						top().seenSeparator = true;
					}
					top().atomCount += 1;
					top().singleWildcardAtom = false;
				}
				top().lastTokenWasQuantifiable = false;
				lastAtomWasWildcard = false;
				i = q.endIdx;
			} else {
				top().atomCount += 1;
				top().singleWildcardAtom =
					!closed.isLookaround &&
					!closed.hasInnerQuantifier &&
					closed.singleWildcardAtom &&
					top().atomCount === 1 &&
					!top().hasAlternation;
				if (!closed.isLookaround) {
					if (top().lastAtomWasWildcardQuantifier && closed.startsWithWildcardQuantifier) {
						throw new EditRuleError(
							'This pattern can take too long to evaluate. Remove consecutive wildcard quantifiers such as .*.*.',
							400
						);
					}
					if (!closed.seenSeparator) {
						top().consecutiveRepeating += closed.consecutiveRepeating;
						if (top().consecutiveRepeating > MAX_CONSECUTIVE_REPEATING) {
							throw new EditRuleError(
								'This pattern can take too long to evaluate. Simplify consecutive repeated expressions.',
								400
							);
						}
						if (closed.consecutiveRepeating > 0) {
							top().lastAtomWasWildcardQuantifier = closed.lastAtomWasWildcardQuantifier;
						}
						if (!top().seenSeparator) {
							top().leadingRepeating += closed.leadingRepeating;
							if (top().leadingRepeating === 1 && closed.startsWithWildcardQuantifier) {
								top().startsWithWildcardQuantifier = true;
							}
						}
					} else {
						if (top().consecutiveRepeating + closed.leadingRepeating > MAX_CONSECUTIVE_REPEATING) {
							throw new EditRuleError(
								'This pattern can take too long to evaluate. Simplify consecutive repeated expressions.',
								400
							);
						}
						top().consecutiveRepeating = closed.consecutiveRepeating;
						top().lastAtomWasWildcardQuantifier = closed.lastAtomWasWildcardQuantifier;
						top().seenSeparator = true;
					}
				}
				top().lastTokenWasQuantifiable = true;
				lastAtomWasWildcard = false;
			}
			if (closed.hasInnerQuantifier) {
				top().hasInnerQuantifier = true;
			}
			if (closed.hasAlternation) {
				top().hasAlternation = true;
			}
			if (closed.hasEmptyAlt) {
				top().hasEmptyAlt = true;
			}
			continue;
		}

		if (ch === '|') {
			alternationCount += 1;
			if (alternationCount > MAX_ALTERNATIONS) {
				throw new EditRuleError(
					`This pattern can take too long to evaluate. Limit alternation branches (|) to at most ${MAX_ALTERNATIONS}.`,
					400
				);
			}
			if (top().lastBranchStartedAt === i) {
				top().hasEmptyAlt = true;
			}
			top().hasAlternation = true;
			top().lastBranchStartedAt = i + 1;
			top().lastTokenWasQuantifiable = false;
			top().consecutiveRepeating = 0;
			top().lastAtomWasWildcardQuantifier = false;
			top().seenSeparator = true;
			lastAtomWasWildcard = false;
			continue;
		}

		if (ch === '*' || ch === '+' || ch === '?' || ch === '{') {
			const q = parseQuantifierAt(pattern, i);
			if (!q) {
				top().lastTokenWasQuantifiable = true;
				lastAtomWasWildcard = false;
				top().atomCount += 1;
				top().singleWildcardAtom = false;
				resetStreakIfFixedOrUnquantified(i + 1);
				continue;
			}
			if (q.kind === 'fixed') {
				if ((q.count ?? 0) > 0) {
					top().consecutiveRepeating = 0;
					top().lastAtomWasWildcardQuantifier = false;
					top().seenSeparator = true;
				}
				top().lastTokenWasQuantifiable = false;
				lastAtomWasWildcard = false;
				i = q.endIdx;
				continue;
			}
			top().hasInnerQuantifier = true;
			recordQuantifier(q.kind, lastAtomWasWildcard);
			top().lastTokenWasQuantifiable = false;
			lastAtomWasWildcard = false;
			i = q.endIdx;
			continue;
		}

		top().lastTokenWasQuantifiable = true;
		const dotWildcard = ch === '.';
		lastAtomWasWildcard = dotWildcard;
		top().atomCount += 1;
		top().singleWildcardAtom = dotWildcard && top().atomCount === 1 && !top().hasAlternation;
		resetStreakIfFixedOrUnquantified(i + 1);
	}

	if (stack.length !== 1) {
		throw new EditRuleError('Unclosed parenthesis in regex pattern.', 400);
	}

	if (extractMode) {
		const validNamed = namedGroups.filter((g) => VALID_CAPTURE_NAMES.has(g));
		if (validNamed.length === 0) {
			throw new EditRuleError(
				'Add at least one named group, for example (?<track>...), so extraction has somewhere to put the result.',
				400
			);
		}
	}

	try {
		new RegExp(pattern, cleanFlags);
	} catch (err) {
		throw new EditRuleError(
			`Invalid regex syntax: ${err instanceof Error ? err.message : 'check pattern syntax.'}`,
			400
		);
	}

	return { pattern, flags: cleanFlags };
}

function cleanOptionalReplacement(raw: unknown, allowEmpty: boolean): string | null {
	if (raw === undefined || raw === null) return null;
	if (typeof raw !== 'string') {
		throw new EditRuleError('Replacement values must be strings.', 400);
	}
	const trimmed = raw.trim();
	if (trimmed.length > MAX_SCROBBLE_FIELD_LEN) {
		throw new EditRuleError(
			`Replacement value must be ${MAX_SCROBBLE_FIELD_LEN} characters or fewer.`,
			400
		);
	}
	if (!allowEmpty && trimmed === '') {
		return '';
	}
	return trimmed;
}

function normalizeAndValidateRuleInput(
	input: CreateOrUpdateRuleInput,
	existing?: typeof editRules.$inferSelect
) {
	const kind: RuleKind =
		input.kind === 'exact'
			? 'exact'
			: input.kind === 'regex'
				? 'regex'
				: existing
					? (existing.kind as RuleKind)
					: 'regex';

	const name =
		typeof input.name === 'string'
			? input.name.trim().slice(0, 120)
			: existing
				? existing.name
				: '';
	const enabled =
		typeof input.enabled === 'boolean' ? input.enabled : existing ? existing.enabled : true;
	const defaultPriority = kind === 'regex' ? 100 : 200;
	const priority =
		typeof input.priority === 'number' && Number.isFinite(input.priority)
			? Math.max(0, Math.min(10_000, Math.floor(input.priority)))
			: existing
				? existing.priority
				: defaultPriority;
	const stopAfterMatch =
		typeof input.stop_after_match === 'boolean'
			? input.stop_after_match
			: existing
				? Boolean(existing.stopAfterMatch)
				: false;

	const replaceArtist =
		input.replace_artist !== undefined
			? cleanOptionalReplacement(input.replace_artist, true)
			: (existing?.replaceArtist ?? null);
	const replaceTrack =
		input.replace_track !== undefined
			? cleanOptionalReplacement(input.replace_track, true)
			: (existing?.replaceTrack ?? null);
	const replaceAlbum =
		input.replace_album !== undefined
			? cleanOptionalReplacement(input.replace_album, true)
			: (existing?.replaceAlbum ?? null);
	const replaceAlbumArtist =
		input.replace_album_artist !== undefined
			? cleanOptionalReplacement(input.replace_album_artist, true)
			: (existing?.replaceAlbumArtist ?? null);

	if (kind === 'exact') {
		const rawMatchArtist =
			typeof input.match_artist === 'string'
				? input.match_artist.trim()
				: (existing?.matchArtist ?? '');
		const rawMatchTrack =
			typeof input.match_track === 'string'
				? input.match_track.trim()
				: (existing?.matchTrack ?? '');
		const rawMatchAlbum =
			input.match_album === null
				? ''
				: typeof input.match_album === 'string'
					? input.match_album.trim()
					: (existing?.matchAlbum ?? '');

		const matchArtist = normalizeKeyPart(rawMatchArtist);
		const matchTrack = normalizeKeyPart(rawMatchTrack);
		const matchAlbum = rawMatchAlbum ? normalizeKeyPart(rawMatchAlbum) : null;

		if (!matchArtist || !matchTrack) {
			throw new EditRuleError('Exact rules require both match_artist and match_track.', 400);
		}
		if (
			replaceArtist === null &&
			replaceTrack === null &&
			replaceAlbum === null &&
			replaceAlbumArtist === null
		) {
			throw new EditRuleError('Exact rules must specify at least one replacement field.', 400);
		}

		return {
			kind: 'exact' as const,
			name: name || `${rawMatchArtist} — ${rawMatchTrack}`,
			enabled,
			priority,
			matchArtist,
			matchTrack,
			matchAlbum,
			regexPattern: null,
			regexFlags: 'i',
			regexFieldsJson: '[]',
			extractMode: false,
			extractSourceField: 'track' as ExtractSourceField,
			stopAfterMatch,
			replaceArtist,
			replaceTrack,
			replaceAlbum,
			replaceAlbumArtist
		};
	}

	const extractMode =
		typeof input.extract_mode === 'boolean'
			? input.extract_mode
			: existing
				? Boolean(existing.extractMode)
				: false;
	const extractSourceField =
		input.extract_source_field !== undefined
			? parseExtractSourceField(input.extract_source_field)
			: parseExtractSourceField(existing?.extractSourceField);

	if (
		input.extract_source_field !== undefined &&
		!VALID_EXTRACT_SOURCES.has(input.extract_source_field as ExtractSourceField)
	) {
		throw new EditRuleError('extract_source_field must be track, artist, album, or combined.', 400);
	}

	const rawPattern =
		typeof input.regex_pattern === 'string' ? input.regex_pattern : (existing?.regexPattern ?? '');
	const rawFlags =
		typeof input.regex_flags === 'string' ? input.regex_flags : (existing?.regexFlags ?? 'i');

	const validatedRegex = validateSafeRegexPattern(rawPattern, rawFlags, extractMode);

	let regexFields: RuleTargetField[];
	if (input.regex_fields !== undefined) {
		if (!Array.isArray(input.regex_fields)) {
			throw new EditRuleError('regex_fields must be an array.', 400);
		}
		regexFields = [
			...new Set(
				input.regex_fields.filter(
					(f): f is RuleTargetField =>
						typeof f === 'string' && VALID_TARGET_FIELDS.has(f as RuleTargetField)
				)
			)
		];
		if (!extractMode && regexFields.length === 0) {
			throw new EditRuleError(
				'Select at least one target field (track, artist, album, or album_artist).',
				400
			);
		}
	} else {
		regexFields = existing ? parseRegexFields(existing.regexFieldsJson) : ['track', 'album'];
	}

	return {
		kind: 'regex' as const,
		name: name || 'Cleanup rule',
		enabled,
		priority,
		matchArtist: null,
		matchTrack: null,
		matchAlbum: null,
		regexPattern: validatedRegex.pattern,
		regexFlags: validatedRegex.flags,
		regexFieldsJson: JSON.stringify(regexFields),
		extractMode,
		extractSourceField,
		stopAfterMatch,
		replaceArtist,
		replaceTrack,
		replaceAlbum,
		replaceAlbumArtist
	};
}

export function listActorEditRules(actorId: string): EditRuleDto[] {
	const rows = db
		.select()
		.from(editRules)
		.where(eq(editRules.actorId, actorId))
		.orderBy(asc(editRules.priority), asc(editRules.createdAt))
		.all();
	return rows.map(ruleRowToDto);
}

export function createActorEditRule(actorId: string, input: CreateOrUpdateRuleInput): EditRuleDto {
	const normalized = normalizeAndValidateRuleInput(input);

	return db.transaction(
		(tx) => {
			const countRow = tx
				.select({ count: sql<number>`count(*)` })
				.from(editRules)
				.where(and(eq(editRules.actorId, actorId), eq(editRules.kind, normalized.kind)))
				.get();

			const existingCount = Number(countRow?.count ?? 0);
			const cap =
				normalized.kind === 'regex' ? MAX_REGEX_RULES_PER_ACTOR : MAX_EXACT_RULES_PER_ACTOR;
			if (existingCount >= cap) {
				throw new EditRuleError(`Maximum of ${cap} ${normalized.kind} rules reached.`, 422);
			}

			const now = new Date();
			const inserted = tx
				.insert(editRules)
				.values({
					actorId,
					...normalized,
					createdAt: now,
					updatedAt: now
				})
				.returning()
				.get();

			return ruleRowToDto(inserted);
		},
		{ behavior: 'immediate' }
	);
}

export function updateActorEditRule(
	actorId: string,
	ruleId: string,
	input: CreateOrUpdateRuleInput
): EditRuleDto {
	const existing = db.select().from(editRules).where(eq(editRules.id, ruleId)).limit(1).get();

	if (!existing) {
		throw new EditRuleError('Edit rule not found.', 404);
	}
	if (existing.actorId !== actorId) {
		throw new EditRuleError('You can only modify your own edit rules.', 403);
	}

	const normalized = normalizeAndValidateRuleInput(input, existing);
	const updated = db
		.update(editRules)
		.set({
			...normalized,
			updatedAt: new Date()
		})
		.where(and(eq(editRules.id, ruleId), eq(editRules.actorId, actorId)))
		.returning()
		.get();

	clearDisabledEditRuleCache(ruleId);
	return ruleRowToDto(updated);
}

export function deleteActorEditRule(actorId: string, ruleId: string): void {
	const existing = db
		.select({ id: editRules.id, actorId: editRules.actorId })
		.from(editRules)
		.where(eq(editRules.id, ruleId))
		.limit(1)
		.get();

	if (!existing) {
		throw new EditRuleError('Edit rule not found.', 404);
	}
	if (existing.actorId !== actorId) {
		throw new EditRuleError('You can only delete your own edit rules.', 403);
	}

	db.delete(editRules)
		.where(and(eq(editRules.id, ruleId), eq(editRules.actorId, actorId)))
		.run();
	clearDisabledEditRuleCache(ruleId);
}

export function upsertRememberedExactRule(params: {
	actorId: string;
	matchArtist: string;
	matchTrack: string;
	matchAlbum?: string | null;
	replaceArtist?: string | null;
	replaceTrack?: string | null;
	replaceAlbum?: string | null;
	replaceAlbumArtist?: string | null;
}): EditRuleDto {
	const matchArtist = normalizeKeyPart(params.matchArtist);
	const matchTrack = normalizeKeyPart(params.matchTrack);
	const matchAlbum = params.matchAlbum?.trim() ? normalizeKeyPart(params.matchAlbum) : null;
	if (!matchArtist || !matchTrack) {
		throw new EditRuleError('Exact rule requires artist and track.', 400);
	}

	return db.transaction(
		(tx) => {
			const candidates = tx
				.select()
				.from(editRules)
				.where(
					and(
						eq(editRules.actorId, params.actorId),
						eq(editRules.kind, 'exact'),
						eq(editRules.matchArtist, matchArtist),
						eq(editRules.matchTrack, matchTrack)
					)
				)
				.all();

			const existing = candidates.find((c) => (c.matchAlbum ?? null) === matchAlbum);
			const now = new Date();

			if (existing) {
				const updated = tx
					.update(editRules)
					.set({
						enabled: true,
						replaceArtist:
							params.replaceArtist !== undefined ? params.replaceArtist : existing.replaceArtist,
						replaceTrack:
							params.replaceTrack !== undefined ? params.replaceTrack : existing.replaceTrack,
						replaceAlbum:
							params.replaceAlbum !== undefined ? params.replaceAlbum : existing.replaceAlbum,
						replaceAlbumArtist:
							params.replaceAlbumArtist !== undefined
								? params.replaceAlbumArtist
								: existing.replaceAlbumArtist,
						updatedAt: now
					})
					.where(eq(editRules.id, existing.id))
					.returning()
					.get();
				return ruleRowToDto(updated);
			}

			const countRow = tx
				.select({ count: sql<number>`count(*)` })
				.from(editRules)
				.where(and(eq(editRules.actorId, params.actorId), eq(editRules.kind, 'exact')))
				.get();
			if (Number(countRow?.count ?? 0) >= MAX_EXACT_RULES_PER_ACTOR) {
				throw new EditRuleError(
					`Maximum of ${MAX_EXACT_RULES_PER_ACTOR} exact rules reached.`,
					422
				);
			}

			const inserted = tx
				.insert(editRules)
				.values({
					actorId: params.actorId,
					kind: 'exact',
					name: `${params.matchArtist.trim()} — ${params.matchTrack.trim()}`,
					enabled: true,
					priority: 200,
					matchArtist,
					matchTrack,
					matchAlbum,
					regexPattern: null,
					regexFlags: 'i',
					regexFieldsJson: '[]',
					extractMode: false,
					extractSourceField: 'track',
					stopAfterMatch: false,
					replaceArtist: params.replaceArtist ?? null,
					replaceTrack: params.replaceTrack ?? null,
					replaceAlbum: params.replaceAlbum ?? null,
					replaceAlbumArtist: params.replaceAlbumArtist ?? null,
					createdAt: now,
					updatedAt: now
				})
				.returning()
				.get();
			return ruleRowToDto(inserted);
		},
		{ behavior: 'immediate' }
	);
}

const PREVIEW_RULE_ID = 'preview-rule';
const MAX_DISABLED_RULE_CACHE = 5000;
const disabledRuleIds = new Set<string>();
const safeRegexCache = new Map<string, { pattern: string; flags: string }>();

export function clearDisabledEditRuleCache(ruleId?: string): void {
	if (ruleId) {
		disabledRuleIds.delete(ruleId);
	} else {
		disabledRuleIds.clear();
	}
}

function disableTimedOutRule(rule: EditRuleDto): void {
	if (!rule.id || rule.id === PREVIEW_RULE_ID) return;
	if (!disabledRuleIds.has(rule.id)) {
		if (disabledRuleIds.size >= MAX_DISABLED_RULE_CACHE) {
			const oldestId = disabledRuleIds.values().next().value;
			if (oldestId !== undefined) disabledRuleIds.delete(oldestId);
		}
		disabledRuleIds.add(rule.id);
	}
	try {
		db.update(editRules)
			.set({
				enabled: false,
				updatedAt: new Date()
			})
			.where(and(eq(editRules.id, rule.id), eq(editRules.enabled, true)))
			.run();
	} catch {
		// In-memory disabledRuleIds cache still prevents repeat worker spawns if DB is busy
	}
}

function getValidatedRuleRegexSpec(
	pattern: string,
	flags: string,
	extractMode: boolean
): { pattern: string; flags: string } | null {
	const key = `${flags}\0${extractMode ? 1 : 0}\0${pattern}`;
	const cached = safeRegexCache.get(key);
	if (cached) {
		return cached;
	}
	try {
		const validated = validateSafeRegexPattern(pattern, flags, extractMode);
		if (safeRegexCache.size >= 500) {
			const oldestKey = safeRegexCache.keys().next().value;
			if (oldestKey !== undefined) safeRegexCache.delete(oldestKey);
		}
		safeRegexCache.set(key, validated);
		return validated;
	} catch {
		return null;
	}
}

export const DEFAULT_EDIT_RULE_BATCH_CHUNK_SIZE = 200;

export interface EditRuleEvaluationResult {
	matched: boolean;
	appliedRuleIds: string[];
	before: RuleSampleFields;
	after: RuleSampleFields;
}

export interface EvaluateEditRulesBatchOptions {
	chunkSize?: number;
}

interface PreparedBatchRule {
	rule: EditRuleDto;
	workerRule: BatchWorkerRule;
}

function normalizeSampleFields(sample: RuleSampleFields): RuleSampleFields {
	return {
		artist: sample.artist.trim().slice(0, MAX_SCROBBLE_FIELD_LEN),
		track: sample.track.trim().slice(0, MAX_SCROBBLE_FIELD_LEN),
		album: sample.album.trim().slice(0, MAX_SCROBBLE_FIELD_LEN),
		album_artist: sample.album_artist.trim().slice(0, MAX_SCROBBLE_FIELD_LEN)
	};
}

function applyExactRule(rule: EditRuleDto, current: RuleSampleFields): boolean {
	const curArtistKey = normalizeKeyPart(current.artist);
	const curTrackKey = normalizeKeyPart(current.track);
	const curAlbumKey = current.album ? normalizeKeyPart(current.album) : '';
	if (
		curArtistKey !== rule.match_artist ||
		curTrackKey !== rule.match_track ||
		(rule.match_album && curAlbumKey !== rule.match_album)
	) {
		return false;
	}

	let changed = false;
	if (rule.replace_artist && rule.replace_artist.trim()) {
		const next = rule.replace_artist.trim().slice(0, MAX_SCROBBLE_FIELD_LEN);
		if (next !== current.artist) {
			current.artist = next;
			changed = true;
		}
	}
	if (rule.replace_track && rule.replace_track.trim()) {
		const next = rule.replace_track.trim().slice(0, MAX_SCROBBLE_FIELD_LEN);
		if (next !== current.track) {
			current.track = next;
			changed = true;
		}
	}
	if (rule.replace_album !== null) {
		const next = rule.replace_album.trim().slice(0, MAX_SCROBBLE_FIELD_LEN);
		if (next !== current.album) {
			current.album = next;
			changed = true;
		}
	}
	if (rule.replace_album_artist !== null) {
		const next = rule.replace_album_artist.trim().slice(0, MAX_SCROBBLE_FIELD_LEN);
		if (next !== current.album_artist) {
			current.album_artist = next;
			changed = true;
		}
	}
	return changed;
}

function evaluateExactRulesOnlyOnSample(
	orderedExactRules: EditRuleDto[],
	before: RuleSampleFields
): EditRuleEvaluationResult {
	const current: RuleSampleFields = { ...before };
	const appliedRuleIds: string[] = [];

	for (const rule of orderedExactRules) {
		if (applyExactRule(rule, current)) {
			appliedRuleIds.push(rule.id);
			if (rule.stop_after_match) {
				break;
			}
		}
	}

	return {
		matched: appliedRuleIds.length > 0,
		appliedRuleIds,
		before,
		after: current
	};
}

function prepareBatchRules(rules: EditRuleDto[]): PreparedBatchRule[] {
	const ordered = [...rules]
		.filter((r) => r.enabled)
		.sort((a, b) => a.priority - b.priority || a.created_at.localeCompare(b.created_at));

	const prepared: PreparedBatchRule[] = [];
	for (const rule of ordered) {
		if (rule.kind === 'exact') {
			prepared.push({
				rule,
				workerRule: {
					id: rule.id,
					kind: 'exact',
					match_artist: rule.match_artist,
					match_track: rule.match_track,
					match_album: rule.match_album,
					replace_artist: rule.replace_artist,
					replace_track: rule.replace_track,
					replace_album: rule.replace_album,
					replace_album_artist: rule.replace_album_artist,
					stop_after_match: rule.stop_after_match
				}
			});
		} else if (rule.regex_pattern) {
			if (disabledRuleIds.has(rule.id)) continue;
			if (rule.extract_mode) {
				const spec = getValidatedRuleRegexSpec(rule.regex_pattern, rule.regex_flags, true);
				if (!spec) continue;
				prepared.push({
					rule,
					workerRule: {
						id: rule.id,
						kind: 'regex_extract',
						pattern: spec.pattern,
						flags: spec.flags,
						extract_source_field: rule.extract_source_field,
						stop_after_match: rule.stop_after_match
					}
				});
			} else {
				if (rule.regex_fields.length === 0) continue;
				const spec = getValidatedRuleRegexSpec(rule.regex_pattern, rule.regex_flags, false);
				if (!spec) continue;
				prepared.push({
					rule,
					workerRule: {
						id: rule.id,
						kind: 'regex_replace',
						pattern: spec.pattern,
						flags: spec.flags,
						regex_fields: rule.regex_fields,
						replace_artist: rule.replace_artist,
						replace_track: rule.replace_track,
						replace_album: rule.replace_album,
						replace_album_artist: rule.replace_album_artist,
						stop_after_match: rule.stop_after_match
					}
				});
			}
		}
	}

	return prepared;
}

function computeBatchChunkTimeoutMs(rowCount: number, regexRuleCount: number): number {
	const scaled = Math.ceil(rowCount * regexRuleCount * 0.25) + REGEX_EVAL_TIMEOUT_MS;
	return Math.min(REGEX_EVAL_TOTAL_BUDGET_MS, Math.max(REGEX_EVAL_TIMEOUT_MS, scaled));
}

async function evaluateOrderedRulesOnSample(
	ordered: EditRuleDto[],
	before: RuleSampleFields,
	sharedLease?: EditRuleWorkerLease
): Promise<EditRuleEvaluationResult> {
	const current: RuleSampleFields = { ...before };
	const appliedRuleIds: string[] = [];

	if (ordered.length === 0) {
		return {
			matched: false,
			appliedRuleIds,
			before,
			after: current
		};
	}

	const evalStartedAt = Date.now();
	let budgetExhausted = false;
	const timedOutSignatures = new Set<string>();
	let localLease: EditRuleWorkerLease | null = null;

	try {
		for (const rule of ordered) {
			let ruleMatched = false;

			if (rule.kind === 'exact') {
				if (applyExactRule(rule, current)) {
					ruleMatched = true;
				}
			} else if (rule.regex_pattern) {
				if (disabledRuleIds.has(rule.id)) continue;
				if (budgetExhausted) continue;

				if (rule.extract_mode) {
					const spec = getValidatedRuleRegexSpec(rule.regex_pattern, rule.regex_flags, true);
					if (!spec) continue;

					const sourceText =
						rule.extract_source_field === 'artist'
							? current.artist
							: rule.extract_source_field === 'album'
								? current.album
								: rule.extract_source_field === 'combined'
									? `${current.artist} — ${current.track}`
									: current.track;

					const sigKey = `E\0${spec.flags}\0${spec.pattern}\0${sourceText}`;
					if (timedOutSignatures.has(sigKey)) {
						disableTimedOutRule(rule);
						continue;
					}

					const remainingBudgetMs = REGEX_EVAL_TOTAL_BUDGET_MS - (Date.now() - evalStartedAt);
					if (remainingBudgetMs <= 0) {
						budgetExhausted = true;
						continue;
					}
					const ruleTimeoutMs = Math.min(REGEX_EVAL_TIMEOUT_MS, remainingBudgetMs);
					const givenFullRuleBudget = ruleTimeoutMs >= REGEX_EVAL_TIMEOUT_MS;

					const activeLease = sharedLease ?? (localLease ??= new EditRuleWorkerLease());
					const outcome = await activeLease.run(
						{
							mode: 'extract',
							pattern: spec.pattern,
							flags: spec.flags,
							sourceText
						},
						ruleTimeoutMs
					);

					if (outcome.status === 'timeout') {
						if (givenFullRuleBudget) {
							timedOutSignatures.add(sigKey);
							disableTimedOutRule(rule);
						} else {
							budgetExhausted = true;
						}
						continue;
					}
					if (outcome.status !== 'ok') {
						continue;
					}

					const groups = outcome.groups;
					if (groups) {
						let changed = false;
						if (typeof groups.artist === 'string' && groups.artist.trim()) {
							const next = groups.artist.trim().slice(0, MAX_SCROBBLE_FIELD_LEN);
							if (next !== current.artist) {
								current.artist = next;
								changed = true;
							}
						}
						if (typeof groups.track === 'string' && groups.track.trim()) {
							const next = groups.track.trim().slice(0, MAX_SCROBBLE_FIELD_LEN);
							if (next !== current.track) {
								current.track = next;
								changed = true;
							}
						}
						if (typeof groups.album === 'string') {
							const next = groups.album.trim().slice(0, MAX_SCROBBLE_FIELD_LEN);
							if (next !== current.album) {
								current.album = next;
								changed = true;
							}
						}
						if (typeof groups.albumArtist === 'string') {
							const next = groups.albumArtist.trim().slice(0, MAX_SCROBBLE_FIELD_LEN);
							if (next !== current.album_artist) {
								current.album_artist = next;
								changed = true;
							}
						}
						if (changed) {
							ruleMatched = true;
						}
					}
				} else {
					const spec = getValidatedRuleRegexSpec(rule.regex_pattern, rule.regex_flags, false);
					if (!spec) continue;

					const items: ReplaceRegexJobItem[] = [];
					for (const field of rule.regex_fields) {
						if (field === 'track') {
							items.push({
								field: 'track',
								text: current.track,
								replace: rule.replace_track ?? ''
							});
						} else if (field === 'artist') {
							items.push({
								field: 'artist',
								text: current.artist,
								replace: rule.replace_artist ?? ''
							});
						} else if (field === 'album' && current.album) {
							items.push({
								field: 'album',
								text: current.album,
								replace: rule.replace_album ?? ''
							});
						} else if (field === 'album_artist' && current.album_artist) {
							items.push({
								field: 'album_artist',
								text: current.album_artist,
								replace: rule.replace_album_artist ?? ''
							});
						}
					}
					if (items.length === 0) continue;

					const sigKey = `R\0${spec.flags}\0${spec.pattern}\0${items.map((it) => it.text).join('\x01')}`;
					if (timedOutSignatures.has(sigKey)) {
						disableTimedOutRule(rule);
						continue;
					}

					const remainingBudgetMs = REGEX_EVAL_TOTAL_BUDGET_MS - (Date.now() - evalStartedAt);
					if (remainingBudgetMs <= 0) {
						budgetExhausted = true;
						continue;
					}
					const ruleTimeoutMs = Math.min(REGEX_EVAL_TIMEOUT_MS, remainingBudgetMs);
					const givenFullRuleBudget = ruleTimeoutMs >= REGEX_EVAL_TIMEOUT_MS;

					const activeLease = sharedLease ?? (localLease ??= new EditRuleWorkerLease());
					const outcome = await activeLease.run(
						{
							mode: 'replace',
							pattern: spec.pattern,
							flags: spec.flags,
							items
						},
						ruleTimeoutMs
					);

					if (outcome.status === 'timeout') {
						if (givenFullRuleBudget) {
							timedOutSignatures.add(sigKey);
							disableTimedOutRule(rule);
						} else {
							budgetExhausted = true;
						}
						continue;
					}
					if (outcome.status !== 'ok') {
						continue;
					}

					const updates = outcome.updates ?? {};
					let changed = false;
					if (updates.track !== undefined) {
						const next = updates.track.replace(/\s+/g, ' ').trim();
						if (next && next !== current.track) {
							current.track = next.slice(0, MAX_SCROBBLE_FIELD_LEN);
							changed = true;
						}
					}
					if (updates.artist !== undefined) {
						const next = updates.artist.replace(/\s+/g, ' ').trim();
						if (next && next !== current.artist) {
							current.artist = next.slice(0, MAX_SCROBBLE_FIELD_LEN);
							changed = true;
						}
					}
					if (updates.album !== undefined) {
						const next = updates.album.replace(/\s+/g, ' ').trim();
						if (next !== current.album) {
							current.album = next.slice(0, MAX_SCROBBLE_FIELD_LEN);
							changed = true;
						}
					}
					if (updates.album_artist !== undefined) {
						const next = updates.album_artist.replace(/\s+/g, ' ').trim();
						if (next !== current.album_artist) {
							current.album_artist = next.slice(0, MAX_SCROBBLE_FIELD_LEN);
							changed = true;
						}
					}
					if (changed) {
						ruleMatched = true;
					}
				}
			}

			if (ruleMatched) {
				appliedRuleIds.push(rule.id);
				if (rule.stop_after_match) {
					break;
				}
			}
		}
	} finally {
		localLease?.release();
	}

	return {
		matched: appliedRuleIds.length > 0,
		appliedRuleIds,
		before,
		after: current
	};
}

export async function evaluateEditRulesOnSample(
	rules: EditRuleDto[],
	sample: RuleSampleFields
): Promise<EditRuleEvaluationResult> {
	const before = normalizeSampleFields(sample);
	const ordered = [...rules]
		.filter((r) => r.enabled)
		.sort((a, b) => a.priority - b.priority || a.created_at.localeCompare(b.created_at));
	return evaluateOrderedRulesOnSample(ordered, before);
}

export async function evaluateEditRulesBatch(
	rules: EditRuleDto[],
	samples: RuleSampleFields[],
	options?: EvaluateEditRulesBatchOptions
): Promise<EditRuleEvaluationResult[]> {
	if (samples.length === 0) {
		return [];
	}

	const beforeList = samples.map(normalizeSampleFields);
	const prepared = prepareBatchRules(rules);

	if (prepared.length === 0) {
		return beforeList.map((before) => ({
			matched: false,
			appliedRuleIds: [],
			before,
			after: { ...before }
		}));
	}

	const initialRegexCount = prepared.reduce(
		(count, item) => count + (item.rule.kind === 'regex' ? 1 : 0),
		0
	);

	if (initialRegexCount === 0) {
		const exactRules = prepared.map((item) => item.rule);
		return beforeList.map((before) => evaluateExactRulesOnlyOnSample(exactRules, before));
	}

	const requestedChunkSize = options?.chunkSize ?? DEFAULT_EDIT_RULE_BATCH_CHUNK_SIZE;
	const chunkSize = Number.isFinite(requestedChunkSize)
		? Math.max(1, Math.floor(requestedChunkSize))
		: DEFAULT_EDIT_RULE_BATCH_CHUNK_SIZE;

	const results = new Array<EditRuleEvaluationResult>(beforeList.length);
	let lease: EditRuleWorkerLease | null = null;

	try {
		for (let chunkStart = 0; chunkStart < beforeList.length; chunkStart += chunkSize) {
			const chunkEnd = Math.min(chunkStart + chunkSize, beforeList.length);
			const activePrepared = prepared.filter(
				(item) => item.rule.kind === 'exact' || !disabledRuleIds.has(item.rule.id)
			);

			if (activePrepared.length === 0) {
				for (let i = chunkStart; i < chunkEnd; i += 1) {
					const before = beforeList[i];
					results[i] = {
						matched: false,
						appliedRuleIds: [],
						before,
						after: { ...before }
					};
				}
				continue;
			}

			const activeRegexCount = activePrepared.reduce(
				(count, item) => count + (item.rule.kind === 'regex' ? 1 : 0),
				0
			);
			if (activeRegexCount === 0) {
				const exactRules = activePrepared.map((item) => item.rule);
				for (let i = chunkStart; i < chunkEnd; i += 1) {
					results[i] = evaluateExactRulesOnlyOnSample(exactRules, beforeList[i]);
				}
				continue;
			}

			lease ??= new EditRuleWorkerLease();
			const chunkRows = beforeList.slice(chunkStart, chunkEnd);
			const chunkTimeoutMs = computeBatchChunkTimeoutMs(chunkRows.length, activeRegexCount);
			const outcome = await lease.run(
				{
					mode: 'batch',
					rules: activePrepared.map((item) => item.workerRule),
					rows: chunkRows,
					maxFieldLen: MAX_SCROBBLE_FIELD_LEN
				},
				chunkTimeoutMs
			);

			if (
				outcome.status === 'ok' &&
				outcome.results &&
				outcome.results.length === chunkRows.length
			) {
				for (let offset = 0; offset < chunkRows.length; offset += 1) {
					const before = beforeList[chunkStart + offset];
					const rowResult = outcome.results[offset];
					results[chunkStart + offset] = {
						matched: rowResult.appliedRuleIds.length > 0,
						appliedRuleIds: rowResult.appliedRuleIds,
						before,
						after: rowResult.after
					};
				}
			} else {
				const fallbackRules = activePrepared.map((item) => item.rule);
				for (let i = chunkStart; i < chunkEnd; i += 1) {
					results[i] = await evaluateOrderedRulesOnSample(fallbackRules, beforeList[i], lease);
				}
			}
		}
	} finally {
		lease?.release();
	}

	return results;
}

export async function testEditRulePayload(params: {
	actorId: string;
	rule?: CreateOrUpdateRuleInput;
	useSavedRules?: boolean;
	sample: Partial<RuleSampleFields>;
}): Promise<{
	matched: boolean;
	applied_rule_ids: string[];
	applied_rule_names: string[];
	before: RuleSampleFields;
	after: RuleSampleFields;
}> {
	const sample: RuleSampleFields = {
		artist:
			typeof params.sample.artist === 'string'
				? params.sample.artist.trim().slice(0, MAX_SCROBBLE_FIELD_LEN)
				: '',
		track:
			typeof params.sample.track === 'string'
				? params.sample.track.trim().slice(0, MAX_SCROBBLE_FIELD_LEN)
				: '',
		album:
			typeof params.sample.album === 'string'
				? params.sample.album.trim().slice(0, MAX_SCROBBLE_FIELD_LEN)
				: '',
		album_artist:
			typeof params.sample.album_artist === 'string'
				? params.sample.album_artist.trim().slice(0, MAX_SCROBBLE_FIELD_LEN)
				: ''
	};

	const rulesToRun: EditRuleDto[] = [];
	if (params.useSavedRules) {
		rulesToRun.push(...listActorEditRules(params.actorId));
	}
	if (params.rule) {
		const validated = normalizeAndValidateRuleInput(params.rule);
		const nowIso = new Date().toISOString();
		rulesToRun.push({
			id: PREVIEW_RULE_ID,
			kind: validated.kind,
			name: validated.name,
			enabled: true,
			priority: validated.priority,
			match_artist: validated.matchArtist,
			match_track: validated.matchTrack,
			match_album: validated.matchAlbum,
			regex_pattern: validated.regexPattern,
			regex_flags: validated.regexFlags,
			regex_fields: parseRegexFields(validated.regexFieldsJson),
			extract_mode: validated.extractMode,
			extract_source_field: validated.extractSourceField,
			stop_after_match: validated.stopAfterMatch,
			replace_artist: validated.replaceArtist,
			replace_track: validated.replaceTrack,
			replace_album: validated.replaceAlbum,
			replace_album_artist: validated.replaceAlbumArtist,
			match_count: 0,
			last_matched_at: null,
			created_at: nowIso,
			updated_at: nowIso
		});
	}

	const nameById = new Map(rulesToRun.map((r) => [r.id, r.name]));
	const outcome = await evaluateEditRulesOnSample(rulesToRun, sample);
	return {
		matched: outcome.matched,
		applied_rule_ids: outcome.appliedRuleIds,
		applied_rule_names: outcome.appliedRuleIds.map((id) => nameById.get(id) ?? id),
		before: outcome.before,
		after: outcome.after
	};
}

export function getEnabledEditRulesForActor(actorId: string): EditRuleDto[] {
	const rows = db
		.select()
		.from(editRules)
		.where(and(eq(editRules.actorId, actorId), eq(editRules.enabled, true)))
		.orderBy(asc(editRules.priority), asc(editRules.createdAt))
		.all();
	return rows.map(ruleRowToDto);
}

export function recordMatchedEditRules(ruleIds: string[]): void {
	if (ruleIds.length === 0) return;
	const uniqueIds = [...new Set(ruleIds)];
	const now = new Date();
	db.transaction(
		(tx) => {
			for (const id of uniqueIds) {
				tx.update(editRules)
					.set({
						matchCount: sql`${editRules.matchCount} + 1`,
						lastMatchedAt: now
					})
					.where(eq(editRules.id, id))
					.run();
			}
		},
		{ behavior: 'immediate' }
	);
}

function upsertReleaseInTx(
	tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
	artistName: string,
	albumName: string
): { id: string; shouldResolveArtwork: boolean } | null {
	const cleanAlbum = albumName.trim();
	if (!cleanAlbum) return null;
	const normalizedKey = normalizeAlbumKey(artistName, cleanAlbum);
	let existing = tx
		.select()
		.from(releases)
		.where(eq(releases.normalizedKey, normalizedKey))
		.limit(1)
		.get();
	if (!existing) {
		tx.insert(releases)
			.values({
				id: crypto.randomUUID(),
				artistName,
				albumName: cleanAlbum,
				normalizedKey
			})
			.onConflictDoNothing({ target: releases.normalizedKey })
			.run();
		existing = tx
			.select()
			.from(releases)
			.where(eq(releases.normalizedKey, normalizedKey))
			.limit(1)
			.get();
	}
	if (!existing) return null;
	return {
		id: existing.id,
		shouldResolveArtwork: !existing.coverUrl && isReleaseArtworkEligible(existing)
	};
}

function parseEditRuleCursor(
	raw: string | null | undefined
): { listenedAtMs: number; id: string } | null {
	if (!raw) return null;
	const trimmed = raw.trim();
	const sep = trimmed.indexOf(':');
	if (sep <= 0 || sep === trimmed.length - 1) return null;
	const ms = Number(trimmed.slice(0, sep));
	const id = trimmed.slice(sep + 1);
	if (!Number.isFinite(ms) || !Number.isInteger(ms) || !id) return null;
	return { listenedAtMs: ms, id };
}

export interface RetroactiveApplySample {
	id: string;
	before: RuleSampleFields;
	after: RuleSampleFields;
}

export async function applyEditRulesRetroactively(params: {
	actorId: string;
	ruleId?: string | null;
	dryRun?: boolean;
	limit?: number;
	cursor?: string | null;
}): Promise<{
	scanned: number;
	matched: number;
	updated: number;
	samples: RetroactiveApplySample[];
	nextCursor: string | null;
	hasMore: boolean;
}> {
	const limit = Math.min(MAX_BULK_EDIT_ROWS, Math.max(1, Math.floor(params.limit ?? 2000)));
	const dryRun = params.dryRun !== false;
	const parsedCursor = parseEditRuleCursor(params.cursor);

	let rulesToRun: EditRuleDto[];
	if (params.ruleId) {
		const row = db.select().from(editRules).where(eq(editRules.id, params.ruleId)).limit(1).get();
		if (!row) {
			throw new EditRuleError('Edit rule not found.', 404);
		}
		if (row.actorId !== params.actorId) {
			throw new EditRuleError('You can only apply your own edit rules.', 403);
		}
		rulesToRun = [{ ...ruleRowToDto(row), enabled: true }];
	} else {
		rulesToRun = getEnabledEditRulesForActor(params.actorId);
	}

	const whereClause = parsedCursor
		? and(
				eq(scrobbles.actorId, params.actorId),
				or(
					lt(scrobbles.listenedAt, new Date(parsedCursor.listenedAtMs)),
					and(
						eq(scrobbles.listenedAt, new Date(parsedCursor.listenedAtMs)),
						lt(scrobbles.id, parsedCursor.id)
					)
				)
			)
		: eq(scrobbles.actorId, params.actorId);

	const fetchedRows = db
		.select({
			id: scrobbles.id,
			artistName: scrobbles.artistName,
			trackName: scrobbles.trackName,
			albumName: scrobbles.albumName,
			albumArtist: scrobbles.albumArtist,
			normalizedArtistKey: scrobbles.normalizedArtistKey,
			normalizedTrackKey: scrobbles.normalizedTrackKey,
			releaseId: scrobbles.releaseId,
			recordingMbid: scrobbles.recordingMbid,
			trackMbId: scrobbles.trackMbId,
			artistMbidsJson: scrobbles.artistMbidsJson,
			isrc: scrobbles.isrc,
			originUrl: scrobbles.originUrl,
			mediaPlayer: scrobbles.mediaPlayer,
			durationMs: scrobbles.durationMs,
			visibility: scrobbles.visibility,
			listenedAt: scrobbles.listenedAt,
			apActivityUri: scrobbles.apActivityUri,
			atprotoUri: scrobbles.atprotoUri,
			atprotoAlphaUri: scrobbles.atprotoAlphaUri
		})
		.from(scrobbles)
		.where(whereClause)
		.orderBy(desc(scrobbles.listenedAt), desc(scrobbles.id))
		.limit(limit + 1)
		.all();

	const hasMore = fetchedRows.length > limit;
	const rows = hasMore ? fetchedRows.slice(0, limit) : fetchedRows;
	const lastRow = rows.length > 0 ? rows[rows.length - 1] : null;
	const nextCursor = hasMore && lastRow ? `${lastRow.listenedAt.getTime()}:${lastRow.id}` : null;

	const matches: Array<{
		row: (typeof rows)[number];
		before: RuleSampleFields;
		after: RuleSampleFields;
		ruleIds: string[];
	}> = [];

	const evaluations = await evaluateEditRulesBatch(
		rulesToRun,
		rows.map((row) => ({
			artist: row.artistName,
			track: row.trackName,
			album: row.albumName,
			album_artist: row.albumArtist ?? ''
		}))
	);

	for (let i = 0; i < rows.length; i += 1) {
		const outcome = evaluations[i];
		if (outcome.matched) {
			matches.push({
				row: rows[i],
				before: outcome.before,
				after: outcome.after,
				ruleIds: outcome.appliedRuleIds
			});
		}
	}

	let updated = 0;
	if (!dryRun && matches.length > 0) {
		const { dispatchEditSyncHooks, migrateActorEntityReferencesInTx, parseStoredArtistMbids } =
			await import('./scrobble');
		type ScrobbleVisibility = import('./scrobble').ScrobbleVisibility;
		type FederatedScrobblePayload = import('./scrobble').FederatedScrobblePayload;
		type EntityReferenceChange = import('./scrobble').EntityReferenceChange;

		const now = new Date();
		const ruleCounts = new Map<string, number>();
		const artworkIds = new Set<string>();
		const syncPayloads: FederatedScrobblePayload[] = [];
		const entityChanges: EntityReferenceChange[] = [];

		db.transaction(
			(tx) => {
				for (const m of matches) {
					const releaseArtist = m.after.album_artist.trim() || m.after.artist;
					const releaseRes = m.after.album
						? upsertReleaseInTx(tx, releaseArtist, m.after.album)
						: null;
					const releaseId = releaseRes?.id ?? null;
					if (releaseRes?.shouldResolveArtwork) {
						artworkIds.add(releaseRes.id);
					}
					const nextArtistKey = normalizeKeyPart(m.after.artist);
					const nextTrackKey = normalizeTrackKey(m.after.artist, m.after.track);
					const res = tx
						.update(scrobbles)
						.set({
							artistName: m.after.artist,
							trackName: m.after.track,
							albumName: m.after.album,
							albumArtist: m.after.album_artist || null,
							normalizedArtistKey: nextArtistKey,
							normalizedTrackKey: nextTrackKey,
							releaseId,
							updatedAt: now
						})
						.where(and(eq(scrobbles.id, m.row.id), eq(scrobbles.actorId, params.actorId)))
						.run();
					updated += res.changes;
					const oldAlbumArtist = m.row.albumArtist?.trim() || m.row.artistName;
					entityChanges.push({
						oldArtistKey: m.row.normalizedArtistKey || normalizeKeyPart(m.row.artistName),
						oldTrackKey: m.row.normalizedTrackKey,
						oldAlbumKey: m.row.albumName
							? normalizeAlbumKey(oldAlbumArtist, m.row.albumName)
							: null,
						oldReleaseId: m.row.releaseId ?? null,
						newArtistName: m.after.artist,
						newTrackName: m.after.track,
						newAlbumName: m.after.album,
						newArtistKey: nextArtistKey,
						newTrackKey: nextTrackKey,
						newAlbumKey: m.after.album ? normalizeAlbumKey(releaseArtist, m.after.album) : null,
						newReleaseId: releaseId
					});
					if (
						syncPayloads.length < 50 &&
						(m.row.apActivityUri || m.row.atprotoUri || m.row.atprotoAlphaUri)
					) {
						const relMbid = releaseId
							? (tx
									.select({ mbid: releases.mbid })
									.from(releases)
									.where(eq(releases.id, releaseId))
									.limit(1)
									.get()?.mbid ?? null)
							: null;
						syncPayloads.push({
							scrobbleId: m.row.id,
							actorId: params.actorId,
							trackName: m.after.track,
							artistName: m.after.artist,
							albumName: m.after.album,
							albumArtist: m.after.album_artist || null,
							durationMs: m.row.durationMs ?? null,
							releaseMbid: relMbid,
							recordingMbid: m.row.recordingMbid ?? null,
							trackMbId: m.row.trackMbId ?? null,
							artistMbids: parseStoredArtistMbids(m.row.artistMbidsJson),
							isrc: m.row.isrc ?? null,
							originUrl: m.row.originUrl ?? null,
							mediaPlayer: m.row.mediaPlayer ?? null,
							visibility: (m.row.visibility as ScrobbleVisibility) || 'public',
							listenedAt: m.row.listenedAt,
							apActivityUri: m.row.apActivityUri,
							atprotoUri: m.row.atprotoUri,
							atprotoAlphaUri: m.row.atprotoAlphaUri
						});
					}
					for (const rid of m.ruleIds) {
						ruleCounts.set(rid, (ruleCounts.get(rid) ?? 0) + 1);
					}
				}
				if (entityChanges.length > 0) {
					migrateActorEntityReferencesInTx(tx, params.actorId, entityChanges);
				}
				for (const [rid, count] of ruleCounts.entries()) {
					tx.update(editRules)
						.set({
							matchCount: sql`${editRules.matchCount} + ${count}`,
							lastMatchedAt: now
						})
						.where(eq(editRules.id, rid))
						.run();
				}
			},
			{ behavior: 'immediate' }
		);

		for (const relId of artworkIds) {
			void resolveReleaseArtwork(relId);
		}
		for (const payload of syncPayloads) {
			dispatchEditSyncHooks(payload);
		}
	}

	return {
		scanned: rows.length,
		matched: matches.length,
		updated,
		samples: matches.slice(0, 12).map((m) => ({
			id: m.row.id,
			before: m.before,
			after: m.after
		})),
		nextCursor,
		hasMore
	};
}
