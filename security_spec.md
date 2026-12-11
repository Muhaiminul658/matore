# Matore Search Security Specification (Phase 0)

## 1. Data Invariants
1. Every `SiteRecord` in `/sites/{siteId}` MUST belong to an authenticated, email-verified owner (`ownerId == request.auth.uid`), and `ownerId` and `createdAt` are immutable after creation.
2. Public search (`get` and `list` on `/sites`) ONLY exposes documents where `resource.data.visibility == 'public'` (or owned by `request.auth.uid`), and `SiteRecord` documents contain zero PII (no emails, phones, or addresses).
3. Private user PII (`/users/{userId}`) is strictly isolated to the owning user (`request.auth.uid == userId`) or a verified admin (`isAdmin()`). Self-assigned privilege escalation is blocked (`role == 'webmaster'`).
4. All timestamps (`createdAt`, `updatedAt`) MUST equal `request.time`.
5. Every string field and array (`keywords.size() <= 12`) enforces strict type and length limits matching `firebase-blueprint.json`.
6. Hosted HTML bundles in `/hostedSites/{domainId}` enforce `ownerId == request.auth.uid`, bounded `entryHtml` (<= 750,000 chars), immutable `ownerId`/`normalizedDomain`/`createdAt`, and public reads only when `visibility == 'public'`.

## 2. Dirty Dozen Adversarial Payloads
1. **Identity Spoofing on Create**: Creating `/sites/abc` or `/hostedSites/site_test_con` with `ownerId: "victim_uid"` while authenticated as `"attacker_uid"` -> `PERMISSION_DENIED`.
2. **Owner Hijack on Update**: Updating `/sites/abc` or `/hostedSites/site_test_con` to change `ownerId` from `"owner_a"` to `"attacker_b"` -> `PERMISSION_DENIED`.
3. **Shadow Field Injection**: Creating `/sites/abc` or `/hostedSites/site_test_con` with an unexpected key `isOfficialVerified: true` -> `PERMISSION_DENIED`.
4. **Timestamp Forgery**: Creating `/sites/abc` with `createdAt: "2020-01-01T00:00:00Z"` instead of `request.time` -> `PERMISSION_DENIED`.
5. **Path ID Poisoning**: Creating `/sites/invalid$id*with/badchars` or a 500-char ID -> `PERMISSION_DENIED`.
6. **Oversized String Exhaustion**: Updating `description` with a 5,000-character string (>360 limit) or `entryHtml` >750,000 chars -> `PERMISSION_DENIED`.
7. **Unbounded Array Bomb**: Submitting `keywords` with 50 items (>12 limit) or non-string first element `[123]` -> `PERMISSION_DENIED`.
8. **Invalid URL Injection**: Submitting `url: "javascript:alert(1)"` failing `^https?://...` regex -> `PERMISSION_DENIED`.
9. **Unverified Email Write**: Attempting write with `email_verified: false` -> `PERMISSION_DENIED`.
10. **PII Blanket Read**: Reading `/users/other_uid` as non-owner/non-admin -> `PERMISSION_DENIED`.
11. **Self-Assigned Admin Role**: Creating `/users/my_uid` with `role: "admin"` -> `PERMISSION_DENIED`.
12. **Private Site Scraping**: Listing `/sites` or `/hostedSites` without filtering to `visibility == 'public'` or `ownerId == request.auth.uid` when private docs exist -> `PERMISSION_DENIED`.
