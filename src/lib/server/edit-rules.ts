import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { db } from './db';
import { editRules, releases, scrobbles } from './db/schema';
import { normalizeAlbumKey, normalizeKeyPart, normalizeTrackKey } from './metadata';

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

function parseQuantifierAt(
	pattern: string,
	idx: number
): { kind: 'repeating' | 'optional'; endIdx: number } | null {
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
		const isRepeating = hasComma ? maxStr === '' || Number(maxStr) > 1 : min > 1;
		const endBase = idx + match[0].length - 1;
		const lazy = pattern[endBase + 1] === '?' ? 1 : 0;
		return { kind: isRepeating ? 'repeating' : 'optional', endIdx: endBase + lazy };
	}
	return null;
}

/**
 * Static ReDoS validator: rejects >200 chars, backreferences, lookbehinds,
 * nested quantifiers (e.g. `(a+)+`, `(a?)+`), quantified alternation/optional groups
 * (e.g. `(a|aa)+b`, `(a|a?)*b`), consecutive/excessive wildcards (e.g. `.*.*.*x`),
 * and invalid regex syntax BEFORE `new RegExp()` is ever invoked on untrusted patterns.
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
	// quantified alternation/optional branches, and wildcard backtracking traps.
	interface GroupFrame {
		hasInnerQuantifier: boolean;
		hasAlternation: boolean;
		hasEmptyAlt: boolean;
		lastBranchStartedAt: number;
		lastTokenWasQuantifiable: boolean;
		consecutiveQuantifiedAtoms: number;
		lastAtomWasWildcardQuantifier: boolean;
	}

	const stack: GroupFrame[] = [
		{
			hasInnerQuantifier: false,
			hasAlternation: false,
			hasEmptyAlt: false,
			lastBranchStartedAt: 0,
			lastTokenWasQuantifiable: false,
			consecutiveQuantifiedAtoms: 0,
			lastAtomWasWildcardQuantifier: false
		}
	];
	let inCharClass = false;
	let lastAtomWasWildcard = false;
	let wildcardQuantifierCount = 0;
	const namedGroups: string[] = [];

	const top = () => stack[stack.length - 1];
	const resetStreakIfUnrepeated = (nextIdx: number) => {
		const nextQ = parseQuantifierAt(pattern, nextIdx);
		if (!nextQ || nextQ.kind !== 'repeating') {
			top().consecutiveQuantifiedAtoms = 0;
			top().lastAtomWasWildcardQuantifier = false;
		}
	};

	for (let i = 0; i < pattern.length; i += 1) {
		const ch = pattern[i];

		if (ch === '\\') {
			const next = pattern[i + 1];
			if (next === undefined) {
				throw new EditRuleError('Trailing backslash in regex pattern.', 400);
			}
			if (!inCharClass && /^[1-9]$/.test(next)) {
				throw new EditRuleError('Backreferences (\\1-\\9) are not allowed for safety.', 400);
			}
			if (!inCharClass && next === 'k' && pattern[i + 2] === '<') {
				throw new EditRuleError('Named backreferences (\\k<...>) are not allowed for safety.', 400);
			}
			top().lastTokenWasQuantifiable = !inCharClass;
			if (!inCharClass) {
				lastAtomWasWildcard = false;
				resetStreakIfUnrepeated(i + 2);
			}
			i += 1;
			continue;
		}

		if (inCharClass) {
			if (ch === ']') {
				inCharClass = false;
				top().lastTokenWasQuantifiable = true;
				lastAtomWasWildcard = false;
				resetStreakIfUnrepeated(i + 1);
			}
			continue;
		}

		if (ch === '[') {
			inCharClass = true;
			top().lastTokenWasQuantifiable = false;
			lastAtomWasWildcard = false;
			continue;
		}

		if (ch === '(') {
			lastAtomWasWildcard = false;
			let groupStart = i + 1;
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
				} else if (pattern[i + 2] === ':' || pattern[i + 2] === '=' || pattern[i + 2] === '!') {
					i += 2;
					groupStart = i + 1;
				} else {
					i += 1;
					groupStart = i + 1;
				}
			}
			stack.push({
				hasInnerQuantifier: false,
				hasAlternation: false,
				hasEmptyAlt: false,
				lastBranchStartedAt: groupStart,
				lastTokenWasQuantifiable: false,
				consecutiveQuantifiedAtoms: 0,
				lastAtomWasWildcardQuantifier: false
			});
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
					top().consecutiveQuantifiedAtoms += 1;
					if (top().consecutiveQuantifiedAtoms >= 4) {
						throw new EditRuleError(
							'This pattern can take too long to evaluate. Simplify consecutive repeated expressions.',
							400
						);
					}
				} else {
					if (closed.hasEmptyAlt) {
						throw new EditRuleError(
							'This pattern can take too long to evaluate. Remove empty alternatives inside optional groups.',
							400
						);
					}
					top().consecutiveQuantifiedAtoms = 0;
				}
				top().hasInnerQuantifier = true;
				top().lastAtomWasWildcardQuantifier = false;
				top().lastTokenWasQuantifiable = false;
				lastAtomWasWildcard = false;
				i = q.endIdx;
			} else {
				top().consecutiveQuantifiedAtoms = 0;
				top().lastAtomWasWildcardQuantifier = false;
				top().lastTokenWasQuantifiable = true;
				lastAtomWasWildcard = false;
			}
			if (closed.hasInnerQuantifier) {
				top().hasInnerQuantifier = true;
			}
			if (closed.hasAlternation) {
				top().hasAlternation = true;
			}
			continue;
		}

		if (ch === '|') {
			if (top().lastBranchStartedAt === i) {
				top().hasEmptyAlt = true;
			}
			top().hasAlternation = true;
			top().lastBranchStartedAt = i + 1;
			top().lastTokenWasQuantifiable = false;
			top().consecutiveQuantifiedAtoms = 0;
			top().lastAtomWasWildcardQuantifier = false;
			lastAtomWasWildcard = false;
			continue;
		}

		if (ch === '*' || ch === '+' || ch === '?' || ch === '{') {
			const q = parseQuantifierAt(pattern, i);
			if (!q) {
				top().lastTokenWasQuantifiable = true;
				top().consecutiveQuantifiedAtoms = 0;
				top().lastAtomWasWildcardQuantifier = false;
				lastAtomWasWildcard = false;
				continue;
			}
			top().hasInnerQuantifier = true;
			if (q.kind === 'repeating') {
				if (lastAtomWasWildcard) {
					wildcardQuantifierCount += 1;
					if (top().lastAtomWasWildcardQuantifier) {
						throw new EditRuleError(
							'This pattern can take too long to evaluate. Remove consecutive wildcard quantifiers such as .*.*.',
							400
						);
					}
					if (wildcardQuantifierCount > 3) {
						throw new EditRuleError(
							'This pattern can take too long to evaluate. Limit wildcard quantifiers (.* / .+) to at most 3.',
							400
						);
					}
					top().lastAtomWasWildcardQuantifier = true;
				} else {
					top().lastAtomWasWildcardQuantifier = false;
				}
				top().consecutiveQuantifiedAtoms += 1;
				if (top().consecutiveQuantifiedAtoms >= 4) {
					throw new EditRuleError(
						'This pattern can take too long to evaluate. Simplify consecutive repeated expressions.',
						400
					);
				}
			} else {
				top().consecutiveQuantifiedAtoms = 0;
				top().lastAtomWasWildcardQuantifier = false;
			}
			top().lastTokenWasQuantifiable = false;
			lastAtomWasWildcard = false;
			i = q.endIdx;
			continue;
		}

		top().lastTokenWasQuantifiable = true;
		lastAtomWasWildcard = ch === '.';
		resetStreakIfUnrepeated(i + 1);
	}

	if (inCharClass) {
		throw new EditRuleError('Unclosed character class in regex pattern.', 400);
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

const safeRegexCache = new Map<string, RegExp>();

function compileValidatedRuleRegex(
	pattern: string,
	flags: string,
	extractMode: boolean
): RegExp | null {
	const key = `${flags}\0${extractMode ? 1 : 0}\0${pattern}`;
	const cached = safeRegexCache.get(key);
	if (cached) {
		cached.lastIndex = 0;
		return cached;
	}
	try {
		const validated = validateSafeRegexPattern(pattern, flags, extractMode);
		const compiled = new RegExp(validated.pattern, validated.flags);
		if (safeRegexCache.size >= 500) {
			const oldestKey = safeRegexCache.keys().next().value;
			if (oldestKey !== undefined) safeRegexCache.delete(oldestKey);
		}
		safeRegexCache.set(key, compiled);
		return compiled;
	} catch {
		return null;
	}
}

export function evaluateEditRulesOnSample(
	rules: EditRuleDto[],
	sample: RuleSampleFields
): {
	matched: boolean;
	appliedRuleIds: string[];
	before: RuleSampleFields;
	after: RuleSampleFields;
} {
	const before: RuleSampleFields = {
		artist: sample.artist.trim().slice(0, MAX_SCROBBLE_FIELD_LEN),
		track: sample.track.trim().slice(0, MAX_SCROBBLE_FIELD_LEN),
		album: sample.album.trim().slice(0, MAX_SCROBBLE_FIELD_LEN),
		album_artist: sample.album_artist.trim().slice(0, MAX_SCROBBLE_FIELD_LEN)
	};
	const current: RuleSampleFields = { ...before };
	const appliedRuleIds: string[] = [];

	const ordered = [...rules]
		.filter((r) => r.enabled)
		.sort((a, b) => a.priority - b.priority || a.created_at.localeCompare(b.created_at));

	for (const rule of ordered) {
		let ruleMatched = false;

		if (rule.kind === 'exact') {
			const curArtistKey = normalizeKeyPart(current.artist);
			const curTrackKey = normalizeKeyPart(current.track);
			const curAlbumKey = current.album ? normalizeKeyPart(current.album) : '';
			if (
				curArtistKey === rule.match_artist &&
				curTrackKey === rule.match_track &&
				(!rule.match_album || curAlbumKey === rule.match_album)
			) {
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
				if (changed) {
					ruleMatched = true;
				}
			}
		} else if (rule.regex_pattern) {
			if (rule.extract_mode) {
				const re = compileValidatedRuleRegex(rule.regex_pattern, rule.regex_flags, true);
				if (!re) continue;
				const sourceText =
					rule.extract_source_field === 'artist'
						? current.artist
						: rule.extract_source_field === 'album'
							? current.album
							: rule.extract_source_field === 'combined'
								? `${current.artist} — ${current.track}`
								: current.track;

				const execRes = re.exec(sourceText);
				const groups = execRes?.groups;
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
				const baseRe = compileValidatedRuleRegex(rule.regex_pattern, rule.regex_flags, false);
				if (!baseRe) continue;
				const globalFlags = baseRe.flags.includes('g') ? baseRe.flags : `${baseRe.flags}g`;
				let globalRe: RegExp;
				try {
					globalRe = new RegExp(baseRe.source, globalFlags);
				} catch {
					continue;
				}

				let changed = false;
				for (const field of rule.regex_fields) {
					if (field === 'track') {
						const rep = rule.replace_track ?? '';
						if (globalRe.test(current.track)) {
							globalRe.lastIndex = 0;
							const next = current.track.replace(globalRe, rep).replace(/\s+/g, ' ').trim();
							if (next && next !== current.track) {
								current.track = next.slice(0, MAX_SCROBBLE_FIELD_LEN);
								changed = true;
							}
						}
						globalRe.lastIndex = 0;
					} else if (field === 'artist') {
						const rep = rule.replace_artist ?? '';
						if (globalRe.test(current.artist)) {
							globalRe.lastIndex = 0;
							const next = current.artist.replace(globalRe, rep).replace(/\s+/g, ' ').trim();
							if (next && next !== current.artist) {
								current.artist = next.slice(0, MAX_SCROBBLE_FIELD_LEN);
								changed = true;
							}
						}
						globalRe.lastIndex = 0;
					} else if (field === 'album') {
						const rep = rule.replace_album ?? '';
						if (current.album && globalRe.test(current.album)) {
							globalRe.lastIndex = 0;
							const next = current.album.replace(globalRe, rep).replace(/\s+/g, ' ').trim();
							if (next !== current.album) {
								current.album = next.slice(0, MAX_SCROBBLE_FIELD_LEN);
								changed = true;
							}
						}
						globalRe.lastIndex = 0;
					} else if (field === 'album_artist') {
						const rep = rule.replace_album_artist ?? '';
						if (current.album_artist && globalRe.test(current.album_artist)) {
							globalRe.lastIndex = 0;
							const next = current.album_artist.replace(globalRe, rep).replace(/\s+/g, ' ').trim();
							if (next !== current.album_artist) {
								current.album_artist = next.slice(0, MAX_SCROBBLE_FIELD_LEN);
								changed = true;
							}
						}
						globalRe.lastIndex = 0;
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

	return {
		matched: appliedRuleIds.length > 0,
		appliedRuleIds,
		before,
		after: current
	};
}

export function testEditRulePayload(params: {
	actorId: string;
	rule?: CreateOrUpdateRuleInput;
	useSavedRules?: boolean;
	sample: Partial<RuleSampleFields>;
}): {
	matched: boolean;
	applied_rule_ids: string[];
	applied_rule_names: string[];
	before: RuleSampleFields;
	after: RuleSampleFields;
} {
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
			id: 'preview-rule',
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
	const outcome = evaluateEditRulesOnSample(rulesToRun, sample);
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
): string | null {
	const cleanAlbum = albumName.trim();
	if (!cleanAlbum) return null;
	const normalizedKey = normalizeAlbumKey(artistName, cleanAlbum);
	let existing = tx
		.select({ id: releases.id })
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
			.select({ id: releases.id })
			.from(releases)
			.where(eq(releases.normalizedKey, normalizedKey))
			.limit(1)
			.get();
	}
	return existing?.id ?? null;
}

export interface RetroactiveApplySample {
	id: string;
	before: RuleSampleFields;
	after: RuleSampleFields;
}

export function applyEditRulesRetroactively(params: {
	actorId: string;
	ruleId?: string | null;
	dryRun?: boolean;
	limit?: number;
}): {
	scanned: number;
	matched: number;
	updated: number;
	samples: RetroactiveApplySample[];
} {
	const limit = Math.min(MAX_BULK_EDIT_ROWS, Math.max(1, Math.floor(params.limit ?? 2000)));
	const dryRun = params.dryRun !== false;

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

	const rows = db
		.select({
			id: scrobbles.id,
			artistName: scrobbles.artistName,
			trackName: scrobbles.trackName,
			albumName: scrobbles.albumName,
			albumArtist: scrobbles.albumArtist
		})
		.from(scrobbles)
		.where(eq(scrobbles.actorId, params.actorId))
		.orderBy(desc(scrobbles.listenedAt))
		.limit(limit)
		.all();

	const matches: Array<{
		id: string;
		before: RuleSampleFields;
		after: RuleSampleFields;
		ruleIds: string[];
	}> = [];

	for (const row of rows) {
		const outcome = evaluateEditRulesOnSample(rulesToRun, {
			artist: row.artistName,
			track: row.trackName,
			album: row.albumName,
			album_artist: row.albumArtist ?? ''
		});
		if (outcome.matched) {
			matches.push({
				id: row.id,
				before: outcome.before,
				after: outcome.after,
				ruleIds: outcome.appliedRuleIds
			});
		}
	}

	let updated = 0;
	if (!dryRun && matches.length > 0) {
		const now = new Date();
		const ruleCounts = new Map<string, number>();

		db.transaction(
			(tx) => {
				for (const m of matches) {
					const releaseId = m.after.album
						? upsertReleaseInTx(tx, m.after.artist, m.after.album)
						: null;
					const res = tx
						.update(scrobbles)
						.set({
							artistName: m.after.artist,
							trackName: m.after.track,
							albumName: m.after.album,
							albumArtist: m.after.album_artist || null,
							normalizedArtistKey: normalizeKeyPart(m.after.artist),
							normalizedTrackKey: normalizeTrackKey(m.after.artist, m.after.track),
							releaseId,
							updatedAt: now
						})
						.where(and(eq(scrobbles.id, m.id), eq(scrobbles.actorId, params.actorId)))
						.run();
					updated += res.changes;
					for (const rid of m.ruleIds) {
						ruleCounts.set(rid, (ruleCounts.get(rid) ?? 0) + 1);
					}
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
	}

	return {
		scanned: rows.length,
		matched: matches.length,
		updated,
		samples: matches.slice(0, 12).map((m) => ({
			id: m.id,
			before: m.before,
			after: m.after
		}))
	};
}
