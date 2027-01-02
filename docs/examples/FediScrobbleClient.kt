// FediScrobbleClient.kt
// Lightweight Kotlin reference client for Android Fediverse apps (Tusky, Pachli, Moshidon, etc.).
// MIT License — uses standard java.net.HttpURLConnection + org.json (adapt easily to OkHttp / Retrofit).

package dev.fediscrobble.pill

import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.net.URLDecoder
import java.net.URLEncoder
import java.time.Instant
import java.util.concurrent.ConcurrentHashMap
import org.json.JSONArray
import org.json.JSONObject

data class FediScrobbleField(
    val name: String,
    val value: String,
    val verifiedAt: String? = null
)

data class FediScrobbleProfile(
    val origin: String,
    val handle: String,
    val profileUrl: String,
    val verified: Boolean,
    val source: String // "field" or "bio"
)

data class FediScrobblePreferences(
    val enabled: Boolean = true,
    val showOnPosts: Boolean = true,
    val originalPostsOnly: Boolean = false,
    val showOnProfiles: Boolean = true,
    val showArtwork: Boolean = true,
    val requireVerified: Boolean = false,
    val followingOnly: Boolean = false
)

data class ListeningTrack(
    val matched: Boolean,
    val live: Boolean,
    val track: String,
    val artist: String,
    val album: String?,
    val coverUrl: String?,
    val listenedAt: String?,
    val deltaSeconds: Int?,
    val url: String
)

object FediScrobbleDiscovery {
    private val fieldHintRe = Regex("""\b(fediscrobble|scrobbl\w*|listening|now\s*playing|music)\b""", RegexOption.IGNORE_CASE)
    private val bioHintRe = Regex("""(?:^|[\s(>])(?:fediscrobble|scrobbl\w*)(?:\s+(?:at|on|profile))?\s*(?:[:—–\-@]\s*)?$""", RegexOption.IGNORE_CASE)
    private val bioBoundaryRe = Regex("""(?:</a>|</p>|<p\b[^>]*>|<br\s*/?>|</?li\b[^>]*>|\r?\n|[|•·])""", RegexOption.IGNORE_CASE)
    private val hostHintRe = Regex("""(?:^|\.)fediscrobble\.""", RegexOption.IGNORE_CASE)
    private val hrefRe = Regex("""href=["'](https?://[^"']+)["']""", RegexOption.IGNORE_CASE)
    private val plainUrlRe = Regex("""(https?://[^\s<"']+)""", RegexOption.IGNORE_CASE)
    private val userPathRe = Regex("""^/(?:users/|@)([^/?#]+)/?$""")

    private fun encodePathSegment(raw: String): String =
        URLEncoder.encode(raw, "UTF-8").replace("+", "%20")

    private fun ipv4ToLong(ip: String): Long? {
        val parts = ip.split('.')
        if (parts.size != 4) return null
        var out = 0L
        for (p in parts) {
            if (!p.matches(Regex("""\d{1,3}"""))) return null
            val n = p.toIntOrNull() ?: return null
            if (n !in 0..255) return null
            out = (out shl 8) or n.toLong()
        }
        return out
    }

    private fun isPrivateIpv4(num: Long): Boolean {
        fun inCidr(base: String, bits: Int): Boolean {
            val b = ipv4ToLong(base) ?: return false
            val mask = if (bits == 0) 0L else (0xFFFFFFFFL shl (32 - bits)) and 0xFFFFFFFFL
            return (num and mask) == (b and mask)
        }
        return inCidr("0.0.0.0", 8) || inCidr("10.0.0.0", 8) || inCidr("100.64.0.0", 10) ||
            inCidr("127.0.0.0", 8) || inCidr("169.254.0.0", 16) || inCidr("172.16.0.0", 12) ||
            inCidr("192.168.0.0", 16) || inCidr("224.0.0.0", 4) || inCidr("240.0.0.0", 4)
    }

    internal fun isBlockedOriginHost(rawHost: String): Boolean {
        val h = rawHost.trim().lowercase().removePrefix("[").removeSuffix("]").trimEnd('.')
        if (h.isEmpty() || h.startsWith(".") || h.contains("..")) return true
        if (h == "localhost" || h.endsWith(".localhost") || h.endsWith(".local") ||
            h.endsWith(".internal") || h.endsWith(".home.arpa")
        ) return true
        ipv4ToLong(h)?.let { return isPrivateIpv4(it) }
        if (h.contains(':')) {
            val clean = h.substringBefore('%')
            if (clean == "::" || clean == "::1") return true
            if (clean.startsWith("::ffff:") || clean.startsWith("::")) {
                val tail = clean.substringAfterLast(':')
                ipv4ToLong(tail)?.let { return isPrivateIpv4(it) }
                if (clean.startsWith("::ffff:")) return true
            }
            val w0 = clean.substringBefore(':').ifEmpty { "0" }.toIntOrNull(16) ?: return true
            if ((w0 and 0xFE00) == 0xFC00 || (w0 and 0xFFC0) == 0xFE80 || (w0 and 0xFF00) == 0xFF00) {
                return true
            }
            return false
        }
        return !h.contains('.') || h.matches(Regex("""(?:0x[0-9a-f]+|\d+)""", RegexOption.IGNORE_CASE))
    }

    fun shouldShowPostPill(
        visibility: String,
        inReplyToId: String?,
        hasQuote: Boolean,
        prefs: FediScrobblePreferences
    ): Boolean {
        if (!prefs.enabled || !prefs.showOnPosts) return false
        if (visibility == "direct") return false
        if (prefs.originalPostsOnly && (inReplyToId != null || hasQuote)) return false
        return true
    }

    fun discover(
        fields: List<FediScrobbleField>,
        bioHtml: String? = null,
        requireVerified: Boolean = false,
        knownHosts: Set<String> = emptySet(),
        allowInsecureHttp: Boolean = false
    ): FediScrobbleProfile? {
        val normalizedKnown = knownHosts.map { it.lowercase() }.toSet()

        for (field in fields) {
            val verified = !field.verifiedAt.isNullOrBlank()
            if (requireVerified && !verified) continue
            val rawUrl = hrefRe.find(field.value)?.groupValues?.get(1)
                ?: plainUrlRe.find(field.value)?.groupValues?.get(1)
                ?: continue
            val parsed = parseProfileUrl(rawUrl, allowInsecureHttp) ?: continue

            val matches = fieldHintRe.containsMatchIn(field.name)
                || hostHintRe.containsMatchIn(parsed.host)
                || normalizedKnown.contains(parsed.host)
            if (!matches) continue

            return FediScrobbleProfile(parsed.origin, parsed.handle, parsed.profileUrl, verified, "field")
        }

        if (!requireVerified && !bioHtml.isNullOrBlank()) {
            val hrefMatches = hrefRe.findAll(bioHtml).toList()
            val candidates = if (hrefMatches.isNotEmpty()) {
                hrefMatches.map { it.groupValues[1] to it.range.first }
            } else {
                plainUrlRe.findAll(bioHtml).map { it.groupValues[1] to it.range.first }.toList()
            }
            for ((rawUrl, startIdx) in candidates) {
                val parsed = parseProfileUrl(rawUrl, allowInsecureHttp) ?: continue

                val prefixStart = (startIdx - 160).coerceAtLeast(0)
                val prefixRaw = bioHtml.substring(prefixStart, startIdx)
                val tailClause = prefixRaw.split(bioBoundaryRe).lastOrNull() ?: ""
                val precedingText = tailClause.replace(Regex("<[^>]+>"), " ").trim()

                val matchesHost = hostHintRe.containsMatchIn(parsed.host) || normalizedKnown.contains(parsed.host)
                val matchesLabel = bioHintRe.containsMatchIn(precedingText)
                if (!matchesHost && !matchesLabel) continue

                return FediScrobbleProfile(parsed.origin, parsed.handle, parsed.profileUrl, false, "bio")
            }
        }

        return null
    }

    private data class ParsedUrl(val origin: String, val host: String, val handle: String, val profileUrl: String)

    private fun parseProfileUrl(raw: String, allowInsecureHttp: Boolean): ParsedUrl? {
        return try {
            val uri = URI(raw)
            val scheme = uri.scheme?.lowercase() ?: return null
            val host = uri.host?.lowercase() ?: return null
            if (scheme == "https") {
                if (!allowInsecureHttp && isBlockedOriginHost(host)) return null
            } else if (!(allowInsecureHttp && scheme == "http")) {
                return null
            }
            val pathMatch = userPathRe.matchEntire(uri.rawPath ?: "") ?: return null
            val handle = try {
                URLDecoder.decode(pathMatch.groupValues[1], "UTF-8")
            } catch (_: Exception) {
                return null
            }
            val portSuffix = if (uri.port != -1) ":${uri.port}" else ""
            val origin = "$scheme://${uri.host}$portSuffix"
            ParsedUrl(origin, host, handle, "$origin/users/${encodePathSegment(handle)}")
        } catch (_: Exception) {
            null
        }
    }
}

class FediScrobbleClient(
    private val timeoutMs: Int = 2500,
    private val windowSeconds: Int = 300,
    private val originBackoffMs: Long = 60_000L,
    private val maxCacheEntries: Int = 2000
) {
    private data class CacheEntry(val track: ListeningTrack?, val expiresAtMs: Long)

    private val atCache = ConcurrentHashMap<String, CacheEntry>()
    private val nowPlayingCache = ConcurrentHashMap<String, CacheEntry>()
    private val originBackoffUntil = ConcurrentHashMap<String, Long>()

    fun clearCache() {
        atCache.clear()
        nowPlayingCache.clear()
        originBackoffUntil.clear()
    }

    private fun optNonNullString(json: JSONObject, key: String): String? {
        if (!json.has(key) || json.isNull(key)) return null
        return json.optString(key).trim().takeIf { it.isNotEmpty() }
    }

    private fun encodePathSegment(raw: String): String =
        URLEncoder.encode(raw, "UTF-8").replace("+", "%20")

    private fun sanitizeHttpUrl(raw: String?, allowInsecureHttp: Boolean = false): String? {
        if (raw.isNullOrBlank()) return null
        return try {
            val uri = URI(raw.trim())
            val scheme = uri.scheme?.lowercase()
            val host = uri.host?.lowercase() ?: return null
            if (scheme == "https" && (allowInsecureHttp || !FediScrobbleDiscovery.isBlockedOriginHost(host))) {
                uri.toASCIIString()
            } else if (allowInsecureHttp && scheme == "http") {
                uri.toASCIIString()
            } else null
        } catch (_: Exception) {
            null
        }
    }

    private fun <V> putBounded(map: ConcurrentHashMap<String, V>, key: String, value: V) {
        if (map.size >= maxCacheEntries && !map.containsKey(key)) {
            val oldest = map.keys.firstOrNull()
            if (oldest != null) map.remove(oldest)
        }
        map[key] = value
    }

    private fun atTtlMs(ts: String, nowMs: Long): Long {
        val parsedMs = try {
            Instant.parse(ts).toEpochMilli()
        } catch (_: Exception) {
            null
        }
        val isHistorical = parsedMs != null && (nowMs - parsedMs) > 10 * 60_000L
        return if (isHistorical) 3_600_000L else 30_000L
    }

    fun getNowPlaying(profile: FediScrobbleProfile): ListeningTrack? {
        val origin = profile.origin.trimEnd('/')
        val key = "$origin::${profile.handle}"
        val now = System.currentTimeMillis()
        nowPlayingCache[key]?.let { if (it.expiresAtMs > now) return it.track }
        if (isBackedOff(origin)) return null

        var conn: HttpURLConnection? = null
        return try {
            val url = URL("$origin/api/v1/actors/${encodePathSegment(profile.handle)}/now-playing")
            conn = (url.openConnection() as HttpURLConnection).apply {
                connectTimeout = timeoutMs
                readTimeout = timeoutMs
                requestMethod = "GET"
            }
            if (conn.responseCode >= 500) { recordFailure(origin); return null }
            if (conn.responseCode != 200) return null

            val json = JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
            val trackName = optNonNullString(json, "track")
            val artistName = optNonNullString(json, "artist")
            val track = if (json.optBoolean("playing") && trackName != null && artistName != null) {
                ListeningTrack(
                    matched = true,
                    live = true,
                    track = trackName,
                    artist = artistName,
                    album = optNonNullString(json, "album"),
                    coverUrl = sanitizeHttpUrl(optNonNullString(json, "cover_url")),
                    listenedAt = null,
                    deltaSeconds = 0,
                    url = sanitizeHttpUrl(optNonNullString(json, "url")) ?: profile.profileUrl
                )
            } else null

            putBounded(nowPlayingCache, key, CacheEntry(track, now + 30_000L))
            track
        } catch (_: Exception) {
            recordFailure(origin)
            null
        } finally {
            conn?.disconnect()
        }
    }

    /** Batch-fetch up to 50 post timestamps for a single author in 1 POST request. */
    fun getListeningBatch(profile: FediScrobbleProfile, timestamps: List<String>): Map<String, ListeningTrack?> {
        val origin = profile.origin.trimEnd('/')
        val now = System.currentTimeMillis()
        val output = mutableMapOf<String, ListeningTrack?>()
        val missing = mutableListOf<String>()

        for (ts in timestamps) {
            val key = "$origin::${profile.handle}::$ts"
            val hit = atCache[key]
            if (hit != null && hit.expiresAtMs > now) {
                output[ts] = hit.track
            } else if (!missing.contains(ts)) {
                missing.add(ts)
            }
        }
        if (missing.isEmpty() || isBackedOff(origin)) return output

        for (chunk in missing.chunked(50)) {
            var conn: HttpURLConnection? = null
            try {
                val url = URL("$origin/api/v1/actors/${encodePathSegment(profile.handle)}/at")
                val payload = JSONObject()
                    .put("timestamps", JSONArray(chunk))
                    .put("window", windowSeconds)
                    .toString()

                conn = (url.openConnection() as HttpURLConnection).apply {
                    connectTimeout = timeoutMs
                    readTimeout = timeoutMs
                    requestMethod = "POST"
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json")
                }
                conn.outputStream.use { it.write(payload.toByteArray(Charsets.UTF_8)) }

                if (conn.responseCode >= 500) { recordFailure(origin); break }
                if (conn.responseCode != 200) continue

                val body = JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
                val actorUrl = body.optJSONObject("actor")?.let { optNonNullString(it, "url") }
                val baseUrl = sanitizeHttpUrl(actorUrl) ?: profile.profileUrl
                val results = body.optJSONObject("results") ?: continue

                for (ts in chunk) {
                    val item = results.optJSONObject(ts)
                    val trackName = item?.let { optNonNullString(it, "track") }
                    val artistName = item?.let { optNonNullString(it, "artist") }
                    val track = if (item != null && item.optBoolean("matched") && trackName != null && artistName != null) {
                        ListeningTrack(
                            matched = true,
                            live = item.optBoolean("live", false),
                            track = trackName,
                            artist = artistName,
                            album = optNonNullString(item, "album"),
                            coverUrl = sanitizeHttpUrl(optNonNullString(item, "cover_url")),
                            listenedAt = optNonNullString(item, "listened_at"),
                            deltaSeconds = if (item.has("delta_seconds") && !item.isNull("delta_seconds")) item.getInt("delta_seconds") else null,
                            url = sanitizeHttpUrl(optNonNullString(item, "url")) ?: baseUrl
                        )
                    } else null
                    val ttlMs = atTtlMs(ts, now)
                    putBounded(atCache, "$origin::${profile.handle}::$ts", CacheEntry(track, now + ttlMs))
                    output[ts] = track
                }
            } catch (_: Exception) {
                recordFailure(origin)
                break
            } finally {
                conn?.disconnect()
            }
        }
        return output
    }

    private fun isBackedOff(origin: String): Boolean {
        val until = originBackoffUntil[origin] ?: return false
        if (until <= System.currentTimeMillis()) {
            originBackoffUntil.remove(origin)
            return false
        }
        return true
    }

    private fun recordFailure(origin: String) {
        putBounded(originBackoffUntil, origin, System.currentTimeMillis() + originBackoffMs)
    }
}
