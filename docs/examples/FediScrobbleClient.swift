// FediScrobbleClient.swift
// Zero-dependency Swift Concurrency reference client for FediScrobble post-time & live listening pills.
// MIT License — copy directly into iOS / macOS Fediverse clients (Ice Cubes, Ivory, Mona, etc.).

import Foundation

public struct FediScrobbleField: Sendable {
    public let name: String
    public let value: String
    public let verifiedAt: String?

    public init(name: String, value: String, verifiedAt: String? = nil) {
        self.name = name
        self.value = value
        self.verifiedAt = verifiedAt
    }
}

public struct FediScrobbleProfile: Sendable, Hashable {
    public let origin: URL
    public let handle: String
    public let profileURL: URL
    public let verified: Bool
    public let source: String // "field" or "bio"
}

public struct FediScrobblePreferences: Sendable {
    public var enabled: Bool = true
    public var showOnPosts: Bool = true
    public var originalPostsOnly: Bool = false
    public var showOnProfiles: Bool = true
    public var showArtwork: Bool = true
    public var requireVerified: Bool = false
    public var followingOnly: Bool = false

    public init() {}
}

public struct ListeningTrack: Codable, Sendable {
    public let matched: Bool
    public let live: Bool
    public let track: String?
    public let artist: String?
    public let album: String?
    public let coverURL: String?
    public let listenedAt: String?
    public let deltaSeconds: Int?
    public let url: String?

    enum CodingKeys: String, CodingKey {
        case matched, live, track, artist, album, url
        case coverURL = "cover_url"
        case listenedAt = "listened_at"
        case deltaSeconds = "delta_seconds"
    }
}

private struct NowPlayingResponse: Codable {
    let playing: Bool?
    let track: String?
    let artist: String?
    let album: String?
    let coverURL: String?
    let url: String?

    enum CodingKeys: String, CodingKey {
        case playing, track, artist, album, url
        case coverURL = "cover_url"
    }
}

private struct BatchRequest: Encodable {
    let timestamps: [String]
    let window: Int
}

private struct BatchResponse: Decodable {
    struct ActorInfo: Decodable { let url: String? }
    let actor: ActorInfo?
    let results: [String: ListeningTrack?]
}

public enum FediScrobbleDiscovery {
    private static let fieldHintRegex = try! NSRegularExpression(
        pattern: #"\b(fediscrobble|scrobbl\w*|listening|now\s*playing|music)\b"#,
        options: [.caseInsensitive]
    )
    private static let bioHintRegex = try! NSRegularExpression(
        pattern: #"(?:^|[\s(>])(?:fediscrobble|scrobbl\w*)(?:\s+(?:at|on|profile))?\s*(?:[:—–\-@]\s*)?$"#,
        options: [.caseInsensitive]
    )
    private static let bioBoundaryRegex = try! NSRegularExpression(
        pattern: #"(?:</a>|</p>|<p\b[^>]*>|<br\s*/?>|</?li\b[^>]*>|\r?\n|[|•·])"#,
        options: [.caseInsensitive]
    )
    private static let hostHintRegex = try! NSRegularExpression(
        pattern: #"(?:^|\.)fediscrobble\."#,
        options: [.caseInsensitive]
    )
    private static let hrefRegex = try! NSRegularExpression(
        pattern: #"href=["'](https?://[^"']+)["']"#,
        options: [.caseInsensitive]
    )
    private static let plainURLRegex = try! NSRegularExpression(
        pattern: #"(https?://[^\s<"']+)"#,
        options: [.caseInsensitive]
    )
    private static let userPathRegex = try! NSRegularExpression(
        pattern: #"^/(?:users/|@)([^/?#]+)/?$"#
    )

    private static func ipv4ToUInt32(_ ip: String) -> UInt32? {
        let parts = ip.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return nil }
        var out: UInt32 = 0
        for p in parts {
            guard !p.isEmpty && p.count <= 3 && p.allSatisfy({ $0.isNumber }),
                  let n = UInt32(p), n <= 255 else { return nil }
            out = (out << 8) | n
        }
        return out
    }

    private static func isPrivateIPv4(_ num: UInt32) -> Bool {
        func inCIDR(_ base: String, _ bits: Int) -> Bool {
            guard let b = ipv4ToUInt32(base) else { return false }
            let mask: UInt32 = bits == 0 ? 0 : (~0 << (32 - bits))
            return (num & mask) == (b & mask)
        }
        return inCIDR("0.0.0.0", 8) || inCIDR("10.0.0.0", 8) || inCIDR("100.64.0.0", 10)
            || inCIDR("127.0.0.0", 8) || inCIDR("169.254.0.0", 16) || inCIDR("172.16.0.0", 12)
            || inCIDR("192.168.0.0", 16) || inCIDR("224.0.0.0", 4) || inCIDR("240.0.0.0", 4)
    }

    fileprivate static func isBlockedOriginHost(_ rawHost: String) -> Bool {
        var h = rawHost.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if h.hasPrefix("[") && h.hasSuffix("]") { h = String(h.dropFirst().dropLast()) }
        while h.hasSuffix(".") { h.removeLast() }
        if h.isEmpty || h.hasPrefix(".") || h.contains("..") { return true }
        if h == "localhost" || h.hasSuffix(".localhost") || h.hasSuffix(".local")
            || h.hasSuffix(".internal") || h.hasSuffix(".home.arpa") { return true }
        if let v4 = ipv4ToUInt32(h) { return isPrivateIPv4(v4) }
        if h.contains(":") {
            let clean = String(h.split(separator: "%", maxSplits: 1)[0])
            if clean == "::" || clean == "::1" { return true }
            if clean.hasPrefix("::ffff:") || clean.hasPrefix("::") {
                let tail = String(clean.split(separator: ":").last ?? "")
                if let mapped = ipv4ToUInt32(tail) { return isPrivateIPv4(mapped) }
                if clean.hasPrefix("::ffff:") { return true }
            }
            let firstHex = String(clean.split(separator: ":", maxSplits: 1, omittingEmptySubsequences: false).first ?? "0")
            guard let w0 = UInt16(firstHex.isEmpty ? "0" : firstHex, radix: 16) else { return true }
            if (w0 & 0xFE00) == 0xFC00 || (w0 & 0xFFC0) == 0xFE80 || (w0 & 0xFF00) == 0xFF00 { return true }
            return false
        }
        return !h.contains(".") || h.range(of: #"^(?:0x[0-9a-f]+|\d+)$"#, options: [.regularExpression, .caseInsensitive]) != nil
    }

    public static func shouldShowPostPill(
        visibility: String,
        inReplyToID: String?,
        hasQuote: Bool,
        prefs: FediScrobblePreferences
    ) -> Bool {
        guard prefs.enabled && prefs.showOnPosts else { return false }
        if visibility == "direct" { return false }
        if prefs.originalPostsOnly && (inReplyToID != nil || hasQuote) { return false }
        return true
    }

    public static func discover(
        fields: [FediScrobbleField],
        bioHTML: String? = nil,
        requireVerified: Bool = false,
        knownHosts: Set<String> = [],
        allowInsecureHttp: Bool = false
    ) -> FediScrobbleProfile? {
        let normalizedKnown = Set(knownHosts.map { $0.lowercased() })

        for field in fields {
            let verified = (field.verifiedAt?.isEmpty == false)
            if requireVerified && !verified { continue }
            guard let rawURL = firstURL(in: field.value),
                  let comps = parseProfileURL(rawURL, allowInsecureHttp: allowInsecureHttp) else { continue }

            let matches = matches(fieldHintRegex, in: field.name)
                || matches(hostHintRegex, in: comps.host)
                || normalizedKnown.contains(comps.host)
            guard matches else { continue }

            return FediScrobbleProfile(
                origin: comps.origin,
                handle: comps.handle,
                profileURL: comps.profileURL,
                verified: verified,
                source: "field"
            )
        }

        if !requireVerified, let bio = bioHTML, !bio.isEmpty {
            let nsBio = bio as NSString
            let hrefMatches = hrefRegex.matches(in: bio, range: NSRange(location: 0, length: nsBio.length))
            let allMatches = hrefMatches.isEmpty
                ? plainURLRegex.matches(in: bio, range: NSRange(location: 0, length: nsBio.length))
                : hrefMatches
            for match in allMatches {
                guard match.numberOfRanges > 1 else { continue }
                let rawURL = nsBio.substring(with: match.range(at: 1))
                guard let comps = parseProfileURL(rawURL, allowInsecureHttp: allowInsecureHttp) else { continue }

                let prefixStart = max(0, match.range.location - 160)
                let prefixRaw = nsBio.substring(with: NSRange(location: prefixStart, length: match.range.location - prefixStart))
                let boundaryMatches = bioBoundaryRegex.matches(in: prefixRaw, range: NSRange(location: 0, length: (prefixRaw as NSString).length))
                let tailRaw: String
                if let lastBoundary = boundaryMatches.last {
                    let afterIdx = lastBoundary.range.location + lastBoundary.range.length
                    tailRaw = (prefixRaw as NSString).substring(from: afterIdx)
                } else {
                    tailRaw = prefixRaw
                }
                let prefixPlain = tailRaw
                    .replacingOccurrences(of: "<[^>]+>", with: " ", options: .regularExpression)
                    .trimmingCharacters(in: .whitespacesAndNewlines)

                let matchesHost = matches(hostHintRegex, in: comps.host) || normalizedKnown.contains(comps.host)
                let matchesBioLabel = matches(bioHintRegex, in: prefixPlain)
                guard matchesHost || matchesBioLabel else { continue }

                return FediScrobbleProfile(
                    origin: comps.origin,
                    handle: comps.handle,
                    profileURL: comps.profileURL,
                    verified: false,
                    source: "bio"
                )
            }
        }

        return nil
    }

    private static func matches(_ regex: NSRegularExpression, in text: String) -> Bool {
        let range = NSRange(text.startIndex..., in: text)
        return regex.firstMatch(in: text, range: range) != nil
    }

    private static func firstURL(in html: String) -> String? {
        let ns = html as NSString
        if let m = hrefRegex.firstMatch(in: html, range: NSRange(location: 0, length: ns.length)),
           m.numberOfRanges > 1 {
            return ns.substring(with: m.range(at: 1))
        }
        return html.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("http")
            ? html.trimmingCharacters(in: .whitespacesAndNewlines)
            : nil
    }

    private static func parseProfileURL(_ raw: String, allowInsecureHttp: Bool) -> (origin: URL, host: String, handle: String, profileURL: URL)? {
        guard let url = URL(string: raw),
              let scheme = url.scheme?.lowercased(),
              let host = url.host?.lowercased() else { return nil }
        if scheme == "https" {
            guard allowInsecureHttp || !isBlockedOriginHost(host) else { return nil }
        } else if !(allowInsecureHttp && scheme == "http") {
            return nil
        }

        let path = url.path
        let nsPath = path as NSString
        guard let m = userPathRegex.firstMatch(in: path, range: NSRange(location: 0, length: nsPath.length)),
              m.numberOfRanges > 1 else { return nil }

        let handle = nsPath.substring(with: m.range(at: 1)).removingPercentEncoding ?? nsPath.substring(with: m.range(at: 1))
        var originComps = URLComponents()
        originComps.scheme = scheme
        originComps.host = url.host
        originComps.port = url.port
        guard let origin = originComps.url else { return nil }
        let profileURL = origin.appendingPathComponent("users").appendingPathComponent(handle)
        return (origin, host, handle, profileURL)
    }
}

public actor FediScrobbleClient {
    private struct CacheEntry {
        let track: ListeningTrack?
        let expiresAt: Date
    }

    private let session: URLSession
    private let windowSeconds: Int
    private let originBackoffSeconds: TimeInterval
    private let maxCacheEntries: Int
    private var atCache: [String: CacheEntry] = [:]
    private var nowPlayingCache: [String: CacheEntry] = [:]
    private var originBackoffUntil: [String: Date] = [:]

    public init(
        timeoutSeconds: TimeInterval = 2.5,
        windowSeconds: Int = 300,
        originBackoffSeconds: TimeInterval = 60,
        maxCacheEntries: Int = 2000
    ) {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = timeoutSeconds
        config.timeoutIntervalForResource = timeoutSeconds + 1
        self.session = URLSession(configuration: config)
        self.windowSeconds = windowSeconds
        self.originBackoffSeconds = originBackoffSeconds
        self.maxCacheEntries = maxCacheEntries
    }

    public func clearCache() {
        atCache.removeAll()
        nowPlayingCache.removeAll()
        originBackoffUntil.removeAll()
    }

    private func sanitizeHttpURL(_ raw: String?) -> String? {
        guard let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines),
              !trimmed.isEmpty,
              let parsed = URL(string: trimmed),
              let scheme = parsed.scheme?.lowercased(),
              (scheme == "https" || scheme == "http") else { return nil }
        return parsed.absoluteString
    }

    private func parseISO8601(_ ts: String) -> Date? {
        let withFrac = ISO8601DateFormatter()
        withFrac.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = withFrac.date(from: ts) { return d }
        let plain = ISO8601DateFormatter()
        plain.formatOptions = [.withInternetDateTime]
        return plain.date(from: ts)
    }

    private func cacheTTL(for ts: String, now: Date) -> TimeInterval {
        if let parsed = parseISO8601(ts), now.timeIntervalSince(parsed) > 600 {
            return 3600
        }
        return 30
    }

    private func setBounded<V>(_ dict: inout [String: V], key: String, value: V) {
        if dict.count >= maxCacheEntries && dict[key] == nil, let oldest = dict.keys.first {
            dict.removeValue(forKey: oldest)
        }
        dict[key] = value
    }

    public func nowPlaying(for profile: FediScrobbleProfile) async -> ListeningTrack? {
        let originKey = profile.origin.absoluteString
        let cacheKey = "\(originKey)::\(profile.handle)"
        if let hit = nowPlayingCache[cacheKey], hit.expiresAt > Date() {
            return hit.track
        }
        if isBackedOff(originKey) { return nil }

        let url = profile.origin
            .appendingPathComponent("api/v1/actors")
            .appendingPathComponent(profile.handle)
            .appendingPathComponent("now-playing")

        do {
            let (data, response) = try await session.data(from: url)
            guard let http = response as? HTTPURLResponse else { return nil }
            if http.statusCode >= 500 { recordFailure(originKey); return nil }
            guard http.statusCode == 200 else { return nil }

            let decoded = try JSONDecoder().decode(NowPlayingResponse.self, from: data)
            let result: ListeningTrack? =
                (decoded.playing == true && decoded.track != nil && decoded.artist != nil)
                ? ListeningTrack(
                    matched: true,
                    live: true,
                    track: decoded.track,
                    artist: decoded.artist,
                    album: decoded.album,
                    coverURL: sanitizeHttpURL(decoded.coverURL),
                    listenedAt: nil,
                    deltaSeconds: 0,
                    url: sanitizeHttpURL(decoded.url) ?? profile.profileURL.absoluteString
                )
                : nil
            setBounded(&nowPlayingCache, key: cacheKey, value: CacheEntry(track: result, expiresAt: Date().addingTimeInterval(30)))
            return result
        } catch {
            recordFailure(originKey)
            return nil
        }
    }

    /// Batch-fetch up to 50 post timestamps for a single author in 1 POST request.
    public func listeningBatch(
        for profile: FediScrobbleProfile,
        timestamps: [String]
    ) async -> [String: ListeningTrack?] {
        let originKey = profile.origin.absoluteString
        var output: [String: ListeningTrack?] = [:]
        var missing: [String] = []
        let now = Date()

        for ts in timestamps {
            let key = "\(originKey)::\(profile.handle)::\(ts)"
            if let hit = atCache[key], hit.expiresAt > now {
                output[ts] = hit.track
            } else if !missing.contains(ts) {
                missing.append(ts)
            }
        }
        guard !missing.isEmpty, !isBackedOff(originKey) else { return output }

        let endpoint = profile.origin
            .appendingPathComponent("api/v1/actors")
            .appendingPathComponent(profile.handle)
            .appendingPathComponent("at")

        for chunkStart in stride(from: 0, to: missing.count, by: 50) {
            let chunk = Array(missing[chunkStart..<min(chunkStart + 50, missing.count)])
            var req = URLRequest(url: endpoint)
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try? JSONEncoder().encode(BatchRequest(timestamps: chunk, window: windowSeconds))

            do {
                let (data, response) = try await session.data(for: req)
                guard let http = response as? HTTPURLResponse else { continue }
                if http.statusCode >= 500 { recordFailure(originKey); break }
                guard http.statusCode == 200 else { continue }

                let decoded = try JSONDecoder().decode(BatchResponse.self, from: data)
                let baseURL = sanitizeHttpURL(decoded.actor?.url) ?? profile.profileURL.absoluteString
                for ts in chunk {
                    let item = decoded.results[ts] ?? nil
                    let valid: ListeningTrack? =
                        if let item, item.matched, item.track != nil, item.artist != nil {
                            ListeningTrack(
                                matched: item.matched,
                                live: item.live,
                                track: item.track,
                                artist: item.artist,
                                album: item.album,
                                coverURL: sanitizeHttpURL(item.coverURL),
                                listenedAt: item.listenedAt,
                                deltaSeconds: item.deltaSeconds,
                                url: sanitizeHttpURL(item.url) ?? baseURL
                            )
                        } else {
                            nil
                        }
                    let ttl = cacheTTL(for: ts, now: now)
                    setBounded(
                        &atCache,
                        key: "\(originKey)::\(profile.handle)::\(ts)",
                        value: CacheEntry(track: valid, expiresAt: Date().addingTimeInterval(ttl))
                    )
                    output[ts] = valid
                }
            } catch {
                recordFailure(originKey)
                break
            }
        }
        return output
    }

    private func isBackedOff(_ origin: String) -> Bool {
        guard let until = originBackoffUntil[origin] else { return false }
        if until <= Date() {
            originBackoffUntil.removeValue(forKey: origin)
            return false
        }
        return true
    }

    private func recordFailure(_ origin: String) {
        setBounded(&originBackoffUntil, key: origin, value: Date().addingTimeInterval(originBackoffSeconds))
    }
}
