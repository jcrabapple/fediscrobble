import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { isActionFailure } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { db } from './db';
import { actors, apiTokens, editRules, localAccounts, scrobbles } from './db/schema';
import { hashScrobbleToken } from './auth';
import {
	EditRuleError,
	applyEditRulesRetroactively,
	clearDisabledEditRuleCache,
	createActorEditRule,
	deleteActorEditRule,
	evaluateEditRulesBatch,
	evaluateEditRulesOnSample,
	listActorEditRules,
	testEditRulePayload,
	updateActorEditRule,
	upsertRememberedExactRule,
	validateSafeRegexPattern
} from './edit-rules';
import { getEditRuleWorkerStats } from './edit-rule-worker';
import {
	bulkDeleteScrobbles,
	bulkEditScrobbles,
	recordScrobble,
	recordScrobblesBatch
} from './scrobble';
import { GET as getRulesApi, POST as postRuleApi } from '../../routes/api/edit-rules/+server';
import {
	DELETE as deleteRuleApi,
	PATCH as patchRuleApi
} from '../../routes/api/edit-rules/[id]/+server';
import { POST as testRuleApi } from '../../routes/api/edit-rules/test/+server';
import { POST as applyRuleApi } from '../../routes/api/edit-rules/apply/+server';
import { POST as bulkEditApi } from '../../routes/api/scrobbles/bulk-edit/+server';
import { POST as bulkDeleteApi } from '../../routes/api/scrobbles/bulk-delete/+server';
import { POST as mobileBulkEditApi } from '../../routes/api/v1/mobile/scrobbles/bulk-edit/+server';
import { GET as mobileRulesApi } from '../../routes/api/v1/mobile/edit-rules/+server';
import { PATCH as patchMobileScrobble } from '../../routes/api/v1/mobile/scrobbles/[id]/+server';
import { _editListenAction } from '../../routes/users/[identifier]/listens/[id]/+page.server';

let actorId: string;
let locals: App.Locals;
const token = 'tok_rules_actor_123456';

beforeAll(async () => {
	const [actor] = await db
		.insert(actors)
		.values({
			uri: 'https://fediscrobble.app/users/rulesactor',
			handle: '@rulesactor@fediscrobble.app',
			displayName: 'Rules Actor',
			isLocal: true
		})
		.returning();
	actorId = actor.id;
	const [account] = await db
		.insert(localAccounts)
		.values({
			actorId,
			username: 'rulesactor',
			instanceDomain: 'mastodon.social',
			mastodonActorUri: 'https://mastodon.social/@rulesactor',
			accessToken: 'tok-rules-actor'
		})
		.returning();
	await db.insert(apiTokens).values({
		actorId,
		tokenHash: hashScrobbleToken(token),
		name: 'Rules Test'
	});
	locals = { user: { actor, account } };
});

afterEach(async () => {
	await db.delete(editRules).where(eq(editRules.actorId, actorId));
	clearDisabledEditRuleCache();
});

describe('ReDoS static validation', () => {
	it('rejects nested quantifiers, lookbehinds, backreferences and oversized patterns before RegExp construction', () => {
		const regexpSpy = vi.spyOn(globalThis, 'RegExp');
		try {
			for (const bad of ['(a+)+$', '([a-zA-Z]+)*$', '(?<=foo)bar', '(a)\\1', 'a'.repeat(201)]) {
				expect(() => validateSafeRegexPattern(bad)).toThrow(EditRuleError);
			}
			expect(regexpSpy).not.toHaveBeenCalled();
		} finally {
			regexpSpy.mockRestore();
		}
	});

	it('rejects invalid flags and empty extraction capture groups', () => {
		expect(() => validateSafeRegexPattern('abc', 'g')).toThrow(/flags may only include/);
		expect(() => validateSafeRegexPattern('abc', 'i', true)).toThrow(/named group/);
		expect(() => validateSafeRegexPattern('(?<track>.*)', 'i', true)).not.toThrow();
	});

	it('rejects quantified alternation/optional groups and wildcard backtracking traps before RegExp construction', () => {
		const regexpSpy = vi.spyOn(globalThis, 'RegExp');
		try {
			for (const bad of [
				'(a|aa)+b',
				'(a|a)*x',
				'(a|a?)*b',
				'(ab|a|b)*c',
				'(a?)+',
				'(?:foo|bar)+',
				'(a|a){2,}',
				'(?:a|b)*',
				'.*.*x',
				'.*.*.*.*x',
				'.*a.*a.*a.*a.*x',
				'[\\s\\S]*a[\\s\\S]*b[\\s\\S]*c[\\s\\S]*x',
				'[\\d\\D]*a[\\d\\D]*b[\\d\\D]*c[\\d\\D]*x',
				'[\\w\\W]*a[\\w\\W]*b[\\w\\W]*c[\\w\\W]*x',
				'[^x]*a[^x]*b[^x]*c[^x]*x',
				'(a+)?',
				'(a+)?(a+)?(a+)?(a+)?x',
				'a?'.repeat(30) + 'x',
				'(.)*a(.)*b(.)*c(.)*x',
				'[a-z]*a[a-z]*b[a-z]*c[a-z]*x',
				'(?:a|a)'.repeat(15) + 'x',
				'a*a*a*x',
				'(.*)(.*)x',
				'[\\s\\S]*[\\s\\S]*x',
				'[^x]*[^y]*x'
			]) {
				let caught: unknown;
				try {
					validateSafeRegexPattern(bad);
				} catch (err) {
					caught = err;
				}
				expect(caught, bad).toBeInstanceOf(EditRuleError);
				expect((caught as EditRuleError).status, bad).toBe(400);
			}
			expect(regexpSpy).not.toHaveBeenCalled();
		} finally {
			regexpSpy.mockRestore();
		}

		// Optional single-pass groups and separated wildcards remain allowed
		expect(() => validateSafeRegexPattern('\\s*\\(\\d{4}\\s+Remaster(?:ed)?\\)$')).not.toThrow();
		expect(() => validateSafeRegexPattern('.*a.*')).not.toThrow();
	});

	it('enforces whole-pattern quantifier and wildcard-class budgets while allowing up to 3', () => {
		const regexpSpy = vi.spyOn(globalThis, 'RegExp');
		try {
			for (const bad of [
				'[\\s\\S]*a[\\s\\S]*b[\\s\\S]*c[\\s\\S]*d[\\s\\S]*x',
				'(?:a)?(?:b)?(?:c)?(?:d)?(?:e)?(?:f)?'
			]) {
				let caught: unknown;
				try {
					validateSafeRegexPattern(bad);
				} catch (err) {
					caught = err;
				}
				expect(caught, bad).toBeInstanceOf(EditRuleError);
				expect((caught as EditRuleError).status, bad).toBe(400);
			}
			expect(regexpSpy).not.toHaveBeenCalled();
		} finally {
			regexpSpy.mockRestore();
		}

		expect(() => validateSafeRegexPattern('[\\s\\S]*a[\\s\\S]*b[\\s\\S]*x')).not.toThrow();
		expect(() => validateSafeRegexPattern('(?:a)?(?:b)?(?:c)?')).not.toThrow();
	});
});

describe('edit rule CRUD and deterministic pipeline', () => {
	it('creates, updates, toggles, lists and deletes rules with ownership checks', () => {
		const created = createActorEditRule(actorId, {
			kind: 'exact',
			match_artist: 'Old Artist',
			match_track: 'Old Track',
			replace_artist: 'New Artist',
			replace_track: 'New Track'
		});
		expect(created.kind).toBe('exact');
		expect(created.match_artist).toBe('old artist');
		expect(listActorEditRules(actorId).some((r) => r.id === created.id)).toBe(true);

		const updated = updateActorEditRule(actorId, created.id, { enabled: false, priority: 150 });
		expect(updated.enabled).toBe(false);
		expect(updated.priority).toBe(150);

		expect(() => updateActorEditRule('other-actor', created.id, { enabled: true })).toThrow(
			/only modify your own/
		);

		deleteActorEditRule(actorId, created.id);
		expect(listActorEditRules(actorId).some((r) => r.id === created.id)).toBe(false);
		expect(() => deleteActorEditRule(actorId, created.id)).toThrow(/not found/);
	});

	it('applies regex cleanup rules with priority, stop_after_match and album_artist replacement', async () => {
		const strip = createActorEditRule(actorId, {
			kind: 'regex',
			name: 'Strip remaster suffix',
			regex_pattern: '\\s*\\(\\d{4}\\s+Remaster(?:ed)?\\)$',
			regex_flags: 'i',
			regex_fields: ['track', 'album'],
			replace_track: '',
			replace_album: ''
		});

		const outcome = await evaluateEditRulesOnSample(listActorEditRules(actorId), {
			artist: 'The Band',
			track: 'Song (2020 Remaster)',
			album: 'Album (2015 Remastered)',
			album_artist: 'The Band'
		});
		expect(outcome.matched).toBe(true);
		expect(outcome.after.track).toBe('Song');
		expect(outcome.after.album).toBe('Album');
		expect(outcome.appliedRuleIds).toContain(strip.id);

		// Extract mode splitting artist/track from the track field
		const extract = createActorEditRule(actorId, {
			kind: 'regex',
			name: 'Split combined',
			regex_pattern: '^(?<artist>[^—]+?) — (?<track>.+)$',
			regex_flags: 'i',
			extract_mode: true,
			extract_source_field: 'track'
		});
		const extracted = await evaluateEditRulesOnSample([extract], {
			artist: 'Unknown',
			track: 'Mystery — Deep Cut',
			album: '',
			album_artist: ''
		});
		expect(extracted.matched).toBe(true);
		expect(extracted.after.artist).toBe('Mystery');
		expect(extracted.after.track).toBe('Deep Cut');

		// extract_source_field=combined reads `${artist} — ${track}`
		const combinedRule = createActorEditRule(actorId, {
			kind: 'regex',
			name: 'Combined source',
			regex_pattern: '^(?<artist>.+?) — (?<track>.*)$',
			regex_flags: 'i',
			extract_mode: true,
			extract_source_field: 'combined'
		});
		const combinedOutcome = await evaluateEditRulesOnSample([combinedRule], {
			artist: 'Combo Artist',
			track: 'Combo Track',
			album: '',
			album_artist: ''
		});
		expect(combinedOutcome.matched).toBe(false);
		deleteActorEditRule(actorId, combinedRule.id);

		const albumArtistRule = createActorEditRule(actorId, {
			kind: 'regex',
			name: 'Album artist from track',
			regex_pattern: '^\\[(?<albumArtist>[^\\]]+)\\]\\s*(?<track>.+)$',
			regex_flags: 'i',
			extract_mode: true,
			extract_source_field: 'track'
		});
		const aaOutcome = await evaluateEditRulesOnSample([albumArtistRule], {
			artist: 'Various',
			track: '[Comp Artist] Comp Track',
			album: '',
			album_artist: ''
		});
		expect(aaOutcome.after.album_artist).toBe('Comp Artist');
		expect(aaOutcome.after.track).toBe('Comp Track');

		deleteActorEditRule(actorId, strip.id);
		deleteActorEditRule(actorId, extract.id);
		deleteActorEditRule(actorId, albumArtistRule.id);
	});

	it('exposes dry-run rule testing with saved rules and preview payloads', async () => {
		const rule = createActorEditRule(actorId, {
			kind: 'exact',
			match_artist: 'Preview Artist',
			match_track: 'Preview Track',
			replace_track: 'Preview Track Fixed'
		});
		const preview = await testEditRulePayload({
			actorId,
			useSavedRules: true,
			sample: { artist: 'Preview Artist', track: 'Preview Track', album: '' }
		});
		expect(preview.matched).toBe(true);
		expect(preview.after.track).toBe('Preview Track Fixed');
		expect(preview.applied_rule_ids).toContain(rule.id);
		deleteActorEditRule(actorId, rule.id);
	});
});

describe('ingest rule application, retroactive apply and bulk hygiene', () => {
	it('rewrites newly submitted scrobbles before dedup and records match counts', async () => {
		const rule = createActorEditRule(actorId, {
			kind: 'regex',
			name: 'Strip explicit tag',
			regex_pattern: '\\s*\\[explicit\\]$',
			regex_flags: 'i',
			regex_fields: ['track'],
			replace_track: ''
		});

		await recordScrobble(actorId, {
			artistName: 'Ingest Artist',
			trackName: 'Ingest Song [explicit]',
			albumName: 'Ingest Album',
			skipFederation: true,
			skipStream: true
		});

		const row = await db
			.select({ trackName: scrobbles.trackName })
			.from(scrobbles)
			.where(eq(scrobbles.actorId, actorId))
			.then((r) => r[r.length - 1]);
		expect(row?.trackName).toBe('Ingest Song');

		const refreshed = listActorEditRules(actorId).find((r) => r.id === rule.id);
		expect(refreshed?.match_count).toBeGreaterThanOrEqual(1);

		// skipEditRules bypasses rule application
		await recordScrobble(actorId, {
			artistName: 'Ingest Artist',
			trackName: 'Other Song [explicit]',
			albumName: 'Ingest Album',
			skipFederation: true,
			skipStream: true,
			skipEditRules: true
		});
		const bypassRow = await db
			.select({ trackName: scrobbles.trackName })
			.from(scrobbles)
			.where(eq(scrobbles.actorId, actorId))
			.orderBy(scrobbles.listenedAt)
			.then((r) => r[r.length - 1]);
		expect(bypassRow?.trackName).toBe('Other Song [explicit]');

		deleteActorEditRule(actorId, rule.id);
	});

	it('applies rules retroactively in dry-run and real modes', async () => {
		await recordScrobblesBatch(
			actorId,
			[
				{
					artistName: 'Retro Artist',
					trackName: 'Retro Song',
					albumName: 'Retro Album',
					listenedAt: new Date(Date.now() - 86_400_000 * 3),
					skipFederation: true,
					skipStream: true,
					skipEditRules: true
				},
				{
					artistName: 'Retro Artist',
					trackName: 'Retro Song',
					albumName: 'Retro Album',
					listenedAt: new Date(Date.now() - 86_400_000 * 2),
					skipFederation: true,
					skipStream: true,
					skipEditRules: true
				}
			],
			{ skipArtworkLookup: true }
		);

		const rule = upsertRememberedExactRule({
			actorId,
			matchArtist: 'Retro Artist',
			matchTrack: 'Retro Song',
			replaceTrack: 'Retro Song (Fixed)'
		});

		const dry = await applyEditRulesRetroactively({ actorId, ruleId: rule.id, dryRun: true });
		expect(dry.matched).toBeGreaterThanOrEqual(2);
		expect(dry.updated).toBe(0);

		const real = await applyEditRulesRetroactively({ actorId, ruleId: rule.id, dryRun: false });
		expect(real.updated).toBeGreaterThanOrEqual(2);

		const rows = await db
			.select({ trackName: scrobbles.trackName })
			.from(scrobbles)
			.where(eq(scrobbles.actorId, actorId));
		expect(rows.filter((r) => r.trackName === 'Retro Song (Fixed)').length).toBeGreaterThanOrEqual(
			2
		);

		deleteActorEditRule(actorId, rule.id);
	});

	it('bulk edits by match and scrobble_ids, remembers rules, and bulk deletes atomically', async () => {
		const now = Date.now();
		await recordScrobblesBatch(
			actorId,
			[
				{
					artistName: 'Bulk Artist',
					trackName: 'Bulk Track',
					albumName: 'Bulk Album',
					listenedAt: new Date(now - 86_400_000 * 5),
					skipFederation: true,
					skipStream: true,
					skipEditRules: true
				},
				{
					artistName: 'Bulk Artist',
					trackName: 'Bulk Track',
					albumName: 'Bulk Album',
					listenedAt: new Date(now - 86_400_000 * 4),
					skipFederation: true,
					skipStream: true,
					skipEditRules: true
				}
			],
			{ skipArtworkLookup: true }
		);

		const editResult = bulkEditScrobbles(actorId, {
			match: { artist: 'Bulk Artist', track: 'Bulk Track' },
			update: { artist: 'Bulk Artist Renamed', track: 'Bulk Track Renamed' },
			rememberRule: true
		});
		expect(editResult.status).toBe('ok');
		if (editResult.status === 'ok') {
			expect(editResult.updated).toBe(2);
			expect(editResult.ruleId).toBeTruthy();
		}

		const updatedRows = await db
			.select({ id: scrobbles.id, artistName: scrobbles.artistName })
			.from(scrobbles)
			.where(eq(scrobbles.actorId, actorId));
		const renamed = updatedRows.filter((r) => r.artistName === 'Bulk Artist Renamed');
		expect(renamed.length).toBe(2);

		const delResult = bulkDeleteScrobbles(
			actorId,
			renamed.map((r) => r.id)
		);
		expect(delResult).toEqual({ status: 'ok', deleted: 2 });

		const remaining = await db
			.select({ id: scrobbles.id })
			.from(scrobbles)
			.where(eq(scrobbles.actorId, actorId));
		expect(remaining.some((r) => renamed.some((x) => x.id === r.id))).toBe(false);

		expect(bulkDeleteScrobbles(actorId, [])).toEqual({
			status: 'invalid',
			error: 'Provide at least one scrobble ID to delete.'
		});
	});
});

describe('edit rule HTTP API', () => {
	it('creates, tests, toggles, applies and deletes rules over HTTP with ReDoS 400s', async () => {
		const badRes = await postRuleApi({
			locals,
			request: new Request('https://fediscrobble.app/api/edit-rules', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					kind: 'regex',
					regex_pattern: '(a+)+$',
					regex_fields: ['track']
				})
			})
		} as Parameters<typeof postRuleApi>[0]);
		expect(badRes.status).toBe(400);
		expect(((await badRes.json()) as { error: string }).error).toMatch(/too long to evaluate/);

		for (const residualBad of [
			'[\\s\\S]*a[\\s\\S]*b[\\s\\S]*c[\\s\\S]*x',
			'(a+)?(a+)?(a+)?(a+)?x',
			'a?'.repeat(30) + 'x'
		]) {
			const residualRes = await postRuleApi({
				locals,
				request: new Request('https://fediscrobble.app/api/edit-rules', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						kind: 'regex',
						regex_pattern: residualBad,
						regex_fields: ['track']
					})
				})
			} as Parameters<typeof postRuleApi>[0]);
			expect(residualRes.status, residualBad).toBe(400);
		}

		const createRes = await postRuleApi({
			locals,
			request: new Request('https://fediscrobble.app/api/edit-rules', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					kind: 'regex',
					name: 'API rule',
					regex_pattern: '\\s*\\(Remastered\\)$',
					regex_fields: ['track'],
					replace_track: ''
				})
			})
		} as Parameters<typeof postRuleApi>[0]);
		expect(createRes.status).toBe(201);
		const created = (await createRes.json()) as { rule: { id: string } };

		const listRes = await getRulesApi({ locals } as Parameters<typeof getRulesApi>[0]);
		expect(listRes.status).toBe(200);
		const listBody = (await listRes.json()) as { total: number; rules: Array<{ id: string }> };
		expect(listBody.rules.some((r) => r.id === created.rule.id)).toBe(true);

		const patchRes = await patchRuleApi({
			locals,
			params: { id: created.rule.id },
			request: new Request(`https://fediscrobble.app/api/edit-rules/${created.rule.id}`, {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ enabled: false })
			})
		} as Parameters<typeof patchRuleApi>[0]);
		expect(patchRes.status).toBe(200);
		expect(((await patchRes.json()) as { rule: { enabled: boolean } }).rule.enabled).toBe(false);

		const testRes = await testRuleApi({
			locals,
			request: new Request('https://fediscrobble.app/api/edit-rules/test', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					rule: {
						kind: 'regex',
						regex_pattern: '\\s*\\(Remastered\\)$',
						regex_fields: ['track'],
						replace_track: ''
					},
					sample: { artist: 'A', track: 'Song (Remastered)', album: '' }
				})
			})
		} as Parameters<typeof testRuleApi>[0]);
		expect(testRes.status).toBe(200);
		const testBody = (await testRes.json()) as { matched: boolean; after: { track: string } };
		expect(testBody.matched).toBe(true);
		expect(testBody.after.track).toBe('Song');

		const applyRes = await applyRuleApi({
			locals,
			request: new Request('https://fediscrobble.app/api/edit-rules/apply', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ rule_id: created.rule.id, dry_run: true })
			})
		} as Parameters<typeof applyRuleApi>[0]);
		expect(applyRes.status).toBe(200);

		const delRes = await deleteRuleApi({
			locals,
			params: { id: created.rule.id }
		} as Parameters<typeof deleteRuleApi>[0]);
		expect(delRes.status).toBe(200);

		const bulkRes = await bulkEditApi({
			locals,
			request: new Request('https://fediscrobble.app/api/scrobbles/bulk-edit', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ match: { scrobble_ids: ['missing-id'] }, update: { track: 'X' } })
			})
		} as Parameters<typeof bulkEditApi>[0]);
		expect(bulkRes.status).toBe(200);
		expect(((await bulkRes.json()) as { updated: number }).updated).toBe(0);

		const bulkDelRes = await bulkDeleteApi({
			locals,
			request: new Request('https://fediscrobble.app/api/scrobbles/bulk-delete', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ scrobble_ids: ['missing-id'] })
			})
		} as Parameters<typeof bulkDeleteApi>[0]);
		expect(bulkDelRes.status).toBe(200);
		expect(((await bulkDelRes.json()) as { deleted: number }).deleted).toBe(0);

		// Mobile: every response, including 401, is private, no-store
		const mobileUnauth = await mobileRulesApi({
			request: new Request('https://fediscrobble.app/api/v1/mobile/edit-rules'),
			url: new URL('https://fediscrobble.app/api/v1/mobile/edit-rules')
		} as Parameters<typeof mobileRulesApi>[0]);
		expect(mobileUnauth.status).toBe(401);
		expect(mobileUnauth.headers.get('cache-control')).toBe('private, no-store');

		const mobileBulk = await mobileBulkEditApi({
			request: new Request('https://fediscrobble.app/api/v1/mobile/scrobbles/bulk-edit', {
				method: 'POST',
				headers: {
					Authorization: `Token ${token}`,
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({ match: { scrobble_ids: ['missing-id'] }, update: { track: 'X' } })
			}),
			url: new URL('https://fediscrobble.app/api/v1/mobile/scrobbles/bulk-edit')
		} as Parameters<typeof mobileBulkEditApi>[0]);
		expect(mobileBulk.status).toBe(200);
		expect(mobileBulk.headers.get('cache-control')).toBe('private, no-store');
	});
});

describe('ReDoS eval guards and remember-rule pre-edit snapshots', () => {
	it('skips unsafe stored regex rules during ingest and caps huge test samples to 300 chars', async () => {
		const [evilRule] = await db
			.insert(editRules)
			.values({
				actorId,
				kind: 'regex',
				name: 'Legacy unsafe rule',
				enabled: true,
				priority: 50,
				regexPattern: '.*.*.*x',
				regexFlags: 'i',
				regexFieldsJson: '["track"]',
				extractMode: false,
				extractSourceField: 'track',
				stopAfterMatch: false,
				replaceTrack: 'HACKED'
			})
			.returning();

		try {
			// `.*.*.*x` on 300 chars takes >1s without the eval guard, but fails fast (no hang)
			const wildcardTrack = 'a'.repeat(300);
			let started = Date.now();
			const wildcardRes = await recordScrobble(actorId, {
				artistName: 'Timing Wildcard Artist',
				trackName: wildcardTrack,
				albumName: 'Timing Album',
				listenedAt: new Date(Date.now() - 30_000),
				skipFederation: true,
				skipStream: true
			});
			expect(Date.now() - started).toBeLessThan(1000);
			const [wildcardRow] = await db
				.select({ trackName: scrobbles.trackName })
				.from(scrobbles)
				.where(eq(scrobbles.id, wildcardRes.scrobbleId!))
				.limit(1);
			expect(wildcardRow?.trackName).toBe(wildcardTrack);

			// `(a|aa)+b` on 300 chars never terminates without the eval guard
			await db
				.update(editRules)
				.set({ regexPattern: '(a|aa)+b' })
				.where(eq(editRules.id, evilRule.id));
			const evilTrack = 'a'.repeat(300);
			started = Date.now();
			const evilRes = await recordScrobble(actorId, {
				artistName: 'Timing Artist',
				trackName: evilTrack,
				albumName: 'Timing Album',
				listenedAt: new Date(),
				skipFederation: true,
				skipStream: true
			});
			expect(Date.now() - started).toBeLessThan(1000);
			const [timingRow] = await db
				.select({ trackName: scrobbles.trackName })
				.from(scrobbles)
				.where(eq(scrobbles.id, evilRes.scrobbleId!))
				.limit(1);
			expect(timingRow?.trackName).toBe(evilTrack);

			// `[\s\S]*a[\s\S]*b[\s\S]*c[\s\S]*d[\s\S]*x` stored pre-fix would hang >20s without the eval guard
			await db
				.update(editRules)
				.set({ regexPattern: '[\\s\\S]*a[\\s\\S]*b[\\s\\S]*c[\\s\\S]*d[\\s\\S]*x' })
				.where(eq(editRules.id, evilRule.id));
			const classWildcardTrack = 'abcd'.repeat(75);
			started = Date.now();
			const classWildcardRes = await recordScrobble(actorId, {
				artistName: 'Timing Class Wildcard Artist',
				trackName: classWildcardTrack,
				albumName: 'Timing Album',
				listenedAt: new Date(Date.now() - 10_000),
				skipFederation: true,
				skipStream: true
			});
			expect(Date.now() - started).toBeLessThan(1000);
			const [classWildcardRow] = await db
				.select({ trackName: scrobbles.trackName })
				.from(scrobbles)
				.where(eq(scrobbles.id, classWildcardRes.scrobbleId!))
				.limit(1);
			expect(classWildcardRow?.trackName).toBe(classWildcardTrack);
		} finally {
			await db.delete(editRules).where(eq(editRules.id, evilRule.id));
		}

		const hugeTrack = 'x'.repeat(2 * 1024 * 1024);
		const started = Date.now();
		const payload = await testEditRulePayload({
			actorId,
			rule: {
				kind: 'regex',
				regex_pattern: 'x+$',
				regex_fields: ['track'],
				replace_track: 'Y'
			},
			sample: { artist: 'A', track: hugeTrack, album: '' }
		});
		expect(Date.now() - started).toBeLessThan(1000);
		expect(payload.before.track.length).toBe(300);
		expect(payload.after.track).toBe('Y');

		const hugeRes = await testRuleApi({
			locals,
			request: new Request('https://fediscrobble.app/api/edit-rules/test', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					rule: {
						kind: 'regex',
						regex_pattern: 'x+$',
						regex_fields: ['track'],
						replace_track: 'Y'
					},
					sample: { artist: 'A', track: hugeTrack, album: '' }
				})
			})
		} as Parameters<typeof testRuleApi>[0]);
		expect(hugeRes.status).toBe(200);
		const hugeBody = (await hugeRes.json()) as {
			before: { track: string };
			after: { track: string };
		};
		expect(hugeBody.before.track.length).toBe(300);
		expect(hugeBody.after.track).toBe('Y');
	});

	it('builds the remembered rule from the pre-edit snapshot on web remember-only edits', async () => {
		const originalRes = await recordScrobble(actorId, {
			artistName: 'Remember Web Old Artist',
			trackName: 'Remember Web Old Track',
			albumName: 'Remember Web Old Album',
			listenedAt: new Date(Date.now() - 60_000),
			skipFederation: true,
			skipStream: true,
			skipEditRules: true
		});
		const scrobbleId = originalRes.scrobbleId!;
		expect(scrobbleId).toBeTruthy();

		const form = new URLSearchParams({
			trackName: 'Remember Web New Track',
			artistName: 'Remember Web New Artist',
			albumName: 'Remember Web New Album',
			rememberRule: 'on'
		});
		const actionRes = await _editListenAction({
			identifier: 'rulesactor',
			id: scrobbleId,
			request: new Request(`https://fediscrobble.app/users/rulesactor/listens/${scrobbleId}`, {
				method: 'POST',
				headers: {
					'content-type': 'application/x-www-form-urlencoded',
					origin: 'https://fediscrobble.app'
				},
				body: form
			}),
			locals
		});
		expect(isActionFailure(actionRes)).toBe(false);
		const ruleId = (actionRes as { ruleId?: string | null }).ruleId;
		expect(ruleId).toBeTruthy();

		const [rule] = await db.select().from(editRules).where(eq(editRules.id, ruleId!)).limit(1);
		expect(rule.matchArtist).toBe('remember web old artist');
		expect(rule.matchTrack).toBe('remember web old track');
		expect(rule.matchAlbum).toBe('remember web old album');
		expect(rule.replaceArtist).toBe('Remember Web New Artist');
		expect(rule.replaceTrack).toBe('Remember Web New Track');
		expect(rule.replaceAlbum).toBe('Remember Web New Album');

		const rewritten = await recordScrobble(actorId, {
			artistName: 'Remember Web Old Artist',
			trackName: 'Remember Web Old Track',
			albumName: 'Remember Web Old Album',
			listenedAt: new Date(),
			skipFederation: true,
			skipStream: true
		});
		const [rewrittenRow] = await db
			.select()
			.from(scrobbles)
			.where(eq(scrobbles.id, rewritten.scrobbleId!))
			.limit(1);
		expect(rewrittenRow.artistName).toBe('Remember Web New Artist');
		expect(rewrittenRow.trackName).toBe('Remember Web New Track');
		expect(rewrittenRow.albumName).toBe('Remember Web New Album');

		await db.delete(editRules).where(eq(editRules.id, ruleId!));
	});

	it('builds the remembered rule from the pre-edit snapshot on mobile remember-only PATCH', async () => {
		const originalRes = await recordScrobble(actorId, {
			artistName: 'Remember Mobile Old Artist',
			trackName: 'Remember Mobile Old Track',
			albumName: 'Remember Mobile Old Album',
			listenedAt: new Date(Date.now() - 60_000),
			skipFederation: true,
			skipStream: true,
			skipEditRules: true
		});
		const scrobbleId = originalRes.scrobbleId!;
		expect(scrobbleId).toBeTruthy();

		const patchRes = await patchMobileScrobble({
			params: { id: scrobbleId },
			request: new Request(`https://fediscrobble.app/api/v1/mobile/scrobbles/${scrobbleId}`, {
				method: 'PATCH',
				headers: {
					Authorization: `Token ${token}`,
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({
					artist: 'Remember Mobile New Artist',
					track: 'Remember Mobile New Track',
					album: 'Remember Mobile New Album',
					remember_rule: true
				})
			}),
			url: new URL(`https://fediscrobble.app/api/v1/mobile/scrobbles/${scrobbleId}`)
		} as Parameters<typeof patchMobileScrobble>[0]);
		expect(patchRes.status).toBe(200);
		expect(patchRes.headers.get('cache-control')).toBe('private, no-store');
		const patchBody = (await patchRes.json()) as { rule_id: string | null };
		expect(patchBody.rule_id).toBeTruthy();

		const [rule] = await db
			.select()
			.from(editRules)
			.where(eq(editRules.id, patchBody.rule_id!))
			.limit(1);
		expect(rule.matchArtist).toBe('remember mobile old artist');
		expect(rule.matchTrack).toBe('remember mobile old track');
		expect(rule.matchAlbum).toBe('remember mobile old album');
		expect(rule.replaceArtist).toBe('Remember Mobile New Artist');
		expect(rule.replaceTrack).toBe('Remember Mobile New Track');
		expect(rule.replaceAlbum).toBe('Remember Mobile New Album');

		const rewritten = await recordScrobble(actorId, {
			artistName: 'Remember Mobile Old Artist',
			trackName: 'Remember Mobile Old Track',
			albumName: 'Remember Mobile Old Album',
			listenedAt: new Date(),
			skipFederation: true,
			skipStream: true
		});
		const [rewrittenRow] = await db
			.select()
			.from(scrobbles)
			.where(eq(scrobbles.id, rewritten.scrobbleId!))
			.limit(1);
		expect(rewrittenRow.artistName).toBe('Remember Mobile New Artist');
		expect(rewrittenRow.trackName).toBe('Remember Mobile New Track');
		expect(rewrittenRow.albumName).toBe('Remember Mobile New Album');

		await db.delete(editRules).where(eq(editRules.id, patchBody.rule_id!));
	});
});

describe('worker-thread regex eval timeout hardening', () => {
	it('enforces single-rule eval timeout, auto-disables offending rule, and avoids worker re-spawns on repeat scrobbles', async () => {
		const slowRule = createActorEditRule(actorId, {
			kind: 'regex',
			name: 'Slow 3-wildcard rule',
			regex_pattern: '[\\s\\S]*a[\\s\\S]*b[\\s\\S]*x',
			regex_flags: 'i',
			regex_fields: ['track', 'artist', 'album', 'album_artist'],
			replace_track: 'SHOULD_NOT_REPLACE'
		});

		const craftedTrack = 'ab'.repeat(150);
		const statsBefore = getEditRuleWorkerStats();
		const startedFirst = Date.now();
		const firstRes = await recordScrobble(actorId, {
			artistName: 'Worker Single Artist',
			trackName: craftedTrack,
			albumName: 'Worker Single Album',
			listenedAt: new Date(Date.now() - 180_000),
			skipFederation: true,
			skipStream: true
		});
		const elapsedFirst = Date.now() - startedFirst;

		expect(elapsedFirst).toBeLessThan(1000);
		expect(firstRes.status).toBe('recorded');
		const [firstRow] = await db
			.select({ trackName: scrobbles.trackName })
			.from(scrobbles)
			.where(eq(scrobbles.id, firstRes.scrobbleId!))
			.limit(1);
		expect(firstRow?.trackName).toBe(craftedTrack);

		const statsAfterFirst = getEditRuleWorkerStats();
		expect(statsAfterFirst.timeoutCount).toBeGreaterThan(statsBefore.timeoutCount);

		const refreshed = listActorEditRules(actorId).find((r) => r.id === slowRule.id);
		expect(refreshed?.enabled).toBe(false);

		// Repeat scrobble must not re-spawn workers or time out again
		const startedRepeat = Date.now();
		const repeatRes = await recordScrobble(actorId, {
			artistName: 'Worker Single Artist Repeat',
			trackName: craftedTrack,
			albumName: 'Worker Single Album',
			listenedAt: new Date(Date.now() - 120_000),
			skipFederation: true,
			skipStream: true
		});
		const elapsedRepeat = Date.now() - startedRepeat;
		expect(elapsedRepeat).toBeLessThan(250);
		expect(repeatRes.status).toBe('recorded');

		// Even with a stale DTO where enabled=true, the in-memory disabled cache skips worker execution
		const staleOutcome = await evaluateEditRulesOnSample([slowRule], {
			artist: 'Worker Single Artist Stale',
			track: craftedTrack,
			album: 'Worker Single Album',
			album_artist: ''
		});
		expect(staleOutcome.matched).toBe(false);
		const statsAfterRepeat = getEditRuleWorkerStats();
		expect(statsAfterRepeat.spawnCount).toBe(statsAfterFirst.spawnCount);
		expect(statsAfterRepeat.timeoutCount).toBe(statsAfterFirst.timeoutCount);

		// Explicit re-enable clears the cached disable so edited rules can run again
		const reenabled = updateActorEditRule(actorId, slowRule.id, {
			enabled: true,
			regex_pattern: '\\s*\\(Live\\)$',
			replace_track: ''
		});
		expect(reenabled.enabled).toBe(true);
		const afterFixOutcome = await evaluateEditRulesOnSample([reenabled], {
			artist: 'Worker Single Artist',
			track: 'Song (Live)',
			album: 'Album',
			album_artist: ''
		});
		expect(afterFixOutcome.matched).toBe(true);
		expect(afterFixOutcome.after.track).toBe('Song');
	});

	it('bounds 50 identical slow regex rules targeting all 4 fields to <2s on crafted 300-char input', async () => {
		const createdIds: string[] = [];
		for (let i = 0; i < 50; i += 1) {
			const rule = createActorEditRule(actorId, {
				kind: 'regex',
				name: `Slow Identical ${i}`,
				priority: 100 + i,
				regex_pattern: '[\\s\\S]*a[\\s\\S]*b[\\s\\S]*x',
				regex_flags: 'i',
				regex_fields: ['track', 'artist', 'album', 'album_artist'],
				replace_track: 'HACKED'
			});
			createdIds.push(rule.id);
		}
		expect(createdIds.length).toBe(50);

		const craftedTrack = 'ab'.repeat(150);
		const started = Date.now();
		const res = await recordScrobble(actorId, {
			artistName: 'Stack50 Artist',
			trackName: craftedTrack,
			albumName: 'Stack50 Album',
			albumArtist: 'Stack50 Album Artist',
			listenedAt: new Date(Date.now() - 240_000),
			skipFederation: true,
			skipStream: true
		});
		const elapsed = Date.now() - started;

		expect(elapsed).toBeLessThan(2000);
		expect(res.status).toBe('recorded');
		const [row] = await db
			.select({ trackName: scrobbles.trackName })
			.from(scrobbles)
			.where(eq(scrobbles.id, res.scrobbleId!))
			.limit(1);
		expect(row?.trackName).toBe(craftedTrack);
		expect(listActorEditRules(actorId).every((r) => r.enabled === false)).toBe(true);
	});

	it('bounds 50 distinct slow regex rules targeting all 4 fields to <2s via total eval budget', async () => {
		for (let i = 0; i < 50; i += 1) {
			createActorEditRule(actorId, {
				kind: 'regex',
				name: `Slow Distinct ${i}`,
				priority: 100 + i,
				regex_pattern: `[\\s\\S]*a[\\s\\S]*b[\\s\\S]*x${i}`,
				regex_flags: 'i',
				regex_fields: ['track', 'artist', 'album', 'album_artist'],
				replace_track: 'HACKED'
			});
		}

		const craftedTrack = 'ab'.repeat(150);
		const started = Date.now();
		const res = await recordScrobble(actorId, {
			artistName: 'Distinct50 Artist',
			trackName: craftedTrack,
			albumName: 'Distinct50 Album',
			albumArtist: 'Distinct50 Album Artist',
			listenedAt: new Date(Date.now() - 300_000),
			skipFederation: true,
			skipStream: true
		});
		const elapsed = Date.now() - started;

		expect(elapsed).toBeLessThan(2000);
		expect(res.status).toBe('recorded');
		const [row] = await db
			.select({ trackName: scrobbles.trackName })
			.from(scrobbles)
			.where(eq(scrobbles.id, res.scrobbleId!))
			.limit(1);
		expect(row?.trackName).toBe(craftedTrack);
	});

	it('preserves legit rules after a slow rule breach and keeps preview-rule unpoisoned', async () => {
		createActorEditRule(actorId, {
			kind: 'regex',
			name: 'Slow First Rule',
			priority: 10,
			regex_pattern: '[\\s\\S]*a[\\s\\S]*b[\\s\\S]*x',
			regex_flags: 'i',
			regex_fields: ['track'],
			replace_track: 'BAD'
		});
		createActorEditRule(actorId, {
			kind: 'regex',
			name: 'Legit Remaster Rule',
			priority: 20,
			regex_pattern: '\\s*\\(\\d{4}\\s+Remaster(?:ed)?\\)$',
			regex_flags: 'i',
			regex_fields: ['track'],
			replace_track: ''
		});

		const trackInput = `${'ab'.repeat(130)} (2022 Remaster)`;
		const res = await recordScrobble(actorId, {
			artistName: 'Mixed Pipeline Artist',
			trackName: trackInput,
			albumName: 'Mixed Album',
			listenedAt: new Date(Date.now() - 360_000),
			skipFederation: true,
			skipStream: true
		});
		expect(res.status).toBe('recorded');
		const [row] = await db
			.select({ trackName: scrobbles.trackName })
			.from(scrobbles)
			.where(eq(scrobbles.id, res.scrobbleId!))
			.limit(1);
		expect(row?.trackName).toBe('ab'.repeat(130));

		// Preview slow rule does not poison preview-rule ID for subsequent fast preview tests
		const slowPreview = await testEditRulePayload({
			actorId,
			rule: {
				kind: 'regex',
				regex_pattern: '[\\s\\S]*a[\\s\\S]*b[\\s\\S]*x',
				regex_fields: ['track'],
				replace_track: 'BAD'
			},
			sample: { artist: 'A', track: 'ab'.repeat(150), album: '' }
		});
		expect(slowPreview.matched).toBe(false);

		const fastPreview = await testEditRulePayload({
			actorId,
			rule: {
				kind: 'regex',
				regex_pattern: '\\s*\\(Remastered\\)$',
				regex_fields: ['track'],
				replace_track: ''
			},
			sample: { artist: 'A', track: 'Good Song (Remastered)', album: '' }
		});
		expect(fastPreview.matched).toBe(true);
		expect(fastPreview.after.track).toBe('Good Song');
	});
});

describe('chunked batch worker edit-rule evaluation', () => {
	it('produces identical before, after, matched, and appliedRuleIds to evaluateEditRulesOnSample across mixed rules', async () => {
		const exactFirst = createActorEditRule(actorId, {
			kind: 'exact',
			name: 'Exact Artist Fix',
			priority: 10,
			match_artist: 'The Beatls',
			match_track: 'Help!',
			replace_artist: 'The Beatles',
			replace_album: 'Help!'
		});
		const extractCombined = createActorEditRule(actorId, {
			kind: 'regex',
			name: 'Extract Combined Track',
			priority: 20,
			regex_pattern: '^(?<artist>[^—]+) — (?<track>[^\\[]+) \\[(?<album>[^\\]]+)\\]$',
			regex_flags: 'i',
			extract_mode: true,
			extract_source_field: 'combined'
		});
		const replaceRemaster = createActorEditRule(actorId, {
			kind: 'regex',
			name: 'Strip Remaster Suffix',
			priority: 30,
			regex_pattern: '\\s*\\(\\d{4}\\s+Remaster(?:ed)?\\)',
			regex_flags: 'i',
			regex_fields: ['track', 'album', 'album_artist'],
			replace_track: '',
			replace_album: '',
			replace_album_artist: ''
		});
		const stopRule = createActorEditRule(actorId, {
			kind: 'regex',
			name: 'Stop On Live Tag',
			priority: 40,
			regex_pattern: '\\s*\\[Live\\]$',
			regex_flags: 'i',
			regex_fields: ['track'],
			replace_track: '',
			stop_after_match: true
		});
		const exactAfterStop = createActorEditRule(actorId, {
			kind: 'exact',
			name: 'Post-Stop Exact Rename',
			priority: 50,
			match_artist: 'Radiohead',
			match_track: 'Creep',
			replace_track: 'Creep (Studio)'
		});
		const extractTrack = createActorEditRule(actorId, {
			kind: 'regex',
			name: 'Extract Artist From Track',
			priority: 60,
			regex_pattern: '^(?<artist>[^-]+) - (?<track>.+)$',
			regex_flags: 'i',
			extract_mode: true,
			extract_source_field: 'track'
		});
		const disabledRule = createActorEditRule(actorId, {
			kind: 'regex',
			name: 'Disabled Rule',
			enabled: false,
			priority: 5,
			regex_pattern: '.*',
			regex_flags: 'i',
			regex_fields: ['track'],
			replace_track: 'SHOULD_NOT_RUN'
		});

		const rules = [
			disabledRule,
			extractTrack,
			exactAfterStop,
			stopRule,
			replaceRemaster,
			extractCombined,
			exactFirst
		];

		const samples = [
			{
				artist: '  The Beatls  ',
				track: 'Help! (2009 Remastered)',
				album: 'Help! (2009 Remaster)',
				album_artist: 'The Beatles (2009 Remaster)'
			},
			{
				artist: 'Radiohead',
				track: 'Creep [Live]',
				album: 'Pablo Honey',
				album_artist: 'Radiohead'
			},
			{
				artist: 'Radiohead',
				track: 'Creep',
				album: 'Pablo Honey',
				album_artist: ''
			},
			{
				artist: 'Various',
				track: 'Boards of Canada - Roygbiv',
				album: '',
				album_artist: ''
			},
			{
				artist: 'Bjork',
				track: 'Hyperballad [Post]',
				album: '',
				album_artist: ''
			},
			{
				artist: 'Clean Artist',
				track: 'Clean Track',
				album: '(2020 Remaster)',
				album_artist: ''
			},
			{
				artist: 'No Match Artist',
				track: 'No Match Track',
				album: 'No Match Album',
				album_artist: 'No Match AA'
			}
		];

		const batchResults = await evaluateEditRulesBatch(rules, samples, { chunkSize: 3 });
		expect(batchResults).toHaveLength(samples.length);

		for (let i = 0; i < samples.length; i += 1) {
			const singleResult = await evaluateEditRulesOnSample(rules, samples[i]);
			expect(batchResults[i]).toEqual(singleResult);
		}
	});

	it('skips worker acquisition when a batch has only exact rules', async () => {
		const exactRule = createActorEditRule(actorId, {
			kind: 'exact',
			name: 'Exact Only Rule',
			priority: 10,
			match_artist: 'Daft Pnk',
			match_track: 'One More Time',
			replace_artist: 'Daft Punk'
		});

		const statsBefore = getEditRuleWorkerStats();
		const results = await evaluateEditRulesBatch(
			[exactRule],
			[
				{ artist: 'Daft Pnk', track: 'One More Time', album: 'Discovery', album_artist: '' },
				{ artist: 'Other', track: 'Song', album: 'Album', album_artist: '' }
			]
		);
		const statsAfter = getEditRuleWorkerStats();

		expect(statsAfter.jobCount).toBe(statsBefore.jobCount);
		expect(statsAfter.spawnCount).toBe(statsBefore.spawnCount);
		expect(results[0].matched).toBe(true);
		expect(results[0].after.artist).toBe('Daft Punk');
		expect(results[0].appliedRuleIds).toEqual([exactRule.id]);
		expect(results[1].matched).toBe(false);
	});

	it('respects per-row skipEditRules in recordScrobblesBatch while preserving indices and rule match counts', async () => {
		const remasterRule = createActorEditRule(actorId, {
			kind: 'regex',
			name: 'Batch Remaster Strip',
			priority: 10,
			regex_pattern: '\\s*\\(Remastered\\)$',
			regex_flags: 'i',
			regex_fields: ['track'],
			replace_track: ''
		});

		const baseTime = Date.now() - 600_000;
		const batchRes = await recordScrobblesBatch(
			actorId,
			[
				{
					artistName: 'Batch Artist 1',
					trackName: 'First Song (Remastered)',
					albumName: 'Album 1',
					listenedAt: new Date(baseTime),
					skipFederation: true,
					skipStream: true
				},
				{
					artistName: 'Batch Artist 2',
					trackName: 'Skipped Song (Remastered)',
					albumName: 'Album 2',
					listenedAt: new Date(baseTime + 60_000),
					skipEditRules: true,
					skipFederation: true,
					skipStream: true
				},
				{
					artistName: 'Batch Artist 3',
					trackName: 'Third Song (Remastered)',
					albumName: 'Album 3',
					listenedAt: new Date(baseTime + 120_000),
					skipFederation: true,
					skipStream: true
				}
			],
			{ skipArtworkLookup: true }
		);

		expect(batchRes.recorded).toBe(3);
		expect(batchRes.results).toHaveLength(3);

		const savedTracks = await Promise.all(
			batchRes.results.map(async (r) => {
				const [row] = await db
					.select({ trackName: scrobbles.trackName })
					.from(scrobbles)
					.where(eq(scrobbles.id, r.scrobbleId!))
					.limit(1);
				return row?.trackName;
			})
		);

		expect(savedTracks).toEqual(['First Song', 'Skipped Song (Remastered)', 'Third Song']);

		const refreshedRule = listActorEditRules(actorId).find((r) => r.id === remasterRule.id);
		expect(refreshedRule?.match_count).toBeGreaterThanOrEqual(1);
	});

	it('falls back safely on slow regex timeout, auto-disables only the offending rule, and applies legit rules to all rows', async () => {
		const slowRule = createActorEditRule(actorId, {
			kind: 'regex',
			name: 'Batch Slow Rule',
			priority: 10,
			regex_pattern: '[\\s\\S]*a[\\s\\S]*b[\\s\\S]*x',
			regex_flags: 'i',
			regex_fields: ['track'],
			replace_track: 'BAD'
		});
		const legitRule = createActorEditRule(actorId, {
			kind: 'regex',
			name: 'Batch Legit Remaster Rule',
			priority: 20,
			regex_pattern: '\\s*\\(2024 Remaster\\)$',
			regex_flags: 'i',
			regex_fields: ['track'],
			replace_track: ''
		});

		const rules = [slowRule, legitRule];
		const craftedBase = 'ab'.repeat(130);
		const samples = [
			{ artist: 'Artist 0', track: `${craftedBase} (2024 Remaster)`, album: 'A', album_artist: '' },
			{ artist: 'Artist 1', track: 'Normal Song 1 (2024 Remaster)', album: 'A', album_artist: '' },
			{ artist: 'Artist 2', track: 'Normal Song 2 (2024 Remaster)', album: 'A', album_artist: '' },
			{ artist: 'Artist 3', track: `${craftedBase} (2024 Remaster)`, album: 'A', album_artist: '' },
			{ artist: 'Artist 4', track: 'Normal Song 4 (2024 Remaster)', album: 'A', album_artist: '' }
		];

		const statsBefore = getEditRuleWorkerStats();
		const results = await evaluateEditRulesBatch(rules, samples, { chunkSize: 3 });
		const statsAfter = getEditRuleWorkerStats();

		expect(statsAfter.timeoutCount).toBeGreaterThan(statsBefore.timeoutCount);
		expect(results).toHaveLength(samples.length);
		expect(results[0].after.track).toBe(craftedBase);
		expect(results[0].appliedRuleIds).toEqual([legitRule.id]);
		expect(results[1].after.track).toBe('Normal Song 1');
		expect(results[1].appliedRuleIds).toEqual([legitRule.id]);
		expect(results[2].after.track).toBe('Normal Song 2');
		expect(results[2].appliedRuleIds).toEqual([legitRule.id]);
		expect(results[3].after.track).toBe(craftedBase);
		expect(results[3].appliedRuleIds).toEqual([legitRule.id]);
		expect(results[4].after.track).toBe('Normal Song 4');
		expect(results[4].appliedRuleIds).toEqual([legitRule.id]);

		const refreshedRules = listActorEditRules(actorId);
		expect(refreshedRules.find((r) => r.id === slowRule.id)?.enabled).toBe(false);
		expect(refreshedRules.find((r) => r.id === legitRule.id)?.enabled).toBe(true);
	});

	it('evaluates 2,000 rows against 10 regex rules in at most 10 worker IPC round-trips and under 100 ms', async () => {
		const rules = Array.from({ length: 10 }, (_, idx) =>
			createActorEditRule(actorId, {
				kind: 'regex',
				name: `Perf Regex Rule ${idx}`,
				priority: 10 + idx,
				regex_pattern: idx === 0 ? '\\s*\\(\\d{4}\\s+Remaster(?:ed)?\\)$' : `\\s*\\[Tag${idx}\\]$`,
				regex_flags: 'i',
				regex_fields: ['track', 'album'],
				replace_track: '',
				replace_album: ''
			})
		);

		const samples = Array.from({ length: 2000 }, (_, idx) => ({
			artist: `Perf Artist ${idx % 50}`,
			track: `Perf Track ${idx} (2021 Remaster)`,
			album: `Perf Album ${idx % 20} [Tag${(idx % 9) + 1}]`,
			album_artist: ''
		}));

		// Warm worker pool with one tiny call so thread startup is not counted
		await evaluateEditRulesBatch(rules, [samples[0]]);

		const statsBefore = getEditRuleWorkerStats();
		const startedAt = performance.now();
		const results = await evaluateEditRulesBatch(rules, samples);
		const elapsedMs = performance.now() - startedAt;
		const statsAfter = getEditRuleWorkerStats();

		const ipcCalls = statsAfter.jobCount - statsBefore.jobCount;
		expect(results).toHaveLength(2000);
		expect(results[0].after.track).toBe('Perf Track 0');
		expect(results[0].after.album).toBe('Perf Album 0');
		expect(results[1999].after.track).toBe('Perf Track 1999');
		expect(ipcCalls).toBeLessThanOrEqual(10);
		expect(elapsedMs).toBeLessThan(100);
	});

	it('paginates applyEditRulesRetroactively with cursor and respects hasMore', async () => {
		const [pageActor] = await db
			.insert(actors)
			.values({
				uri: 'https://fediscrobble.app/users/rulescursor',
				handle: '@rulescursor@fediscrobble.app',
				displayName: 'Rules Cursor',
				isLocal: true
			})
			.returning();
		const rule = createActorEditRule(pageActor.id, {
			kind: 'regex',
			name: 'Cursor Rename',
			regex_pattern: '^Old Cursor Band$',
			regex_flags: 'i',
			regex_fields: ['artist'],
			replace_artist: 'New Cursor Band'
		});
		const base = Date.parse('2026-06-01T12:00:00Z');
		for (let i = 0; i < 3; i += 1) {
			await recordScrobble(pageActor.id, {
				artistName: 'Old Cursor Band',
				trackName: `Track ${i}`,
				albumName: 'Cursor LP',
				listenedAt: new Date(base + i * 300_000),
				skipFederation: true,
				skipStream: true,
				skipEditRules: true
			});
		}

		const batch1 = await applyEditRulesRetroactively({
			actorId: pageActor.id,
			ruleId: rule.id,
			dryRun: false,
			limit: 2
		});
		expect(batch1.scanned).toBe(2);
		expect(batch1.updated).toBe(2);
		expect(batch1.hasMore).toBe(true);
		expect(batch1.nextCursor).toBeTruthy();

		const batch2 = await applyEditRulesRetroactively({
			actorId: pageActor.id,
			ruleId: rule.id,
			dryRun: false,
			limit: 2,
			cursor: batch1.nextCursor
		});
		expect(batch2.scanned).toBe(1);
		expect(batch2.updated).toBe(1);
		expect(batch2.hasMore).toBe(false);
		expect(batch2.nextCursor).toBeNull();
	});
});
