# Issue #21 — QA & Automated Test Verification Report

- **Project:** CO3103 Online Learning Platform with Real-Time Collaborative Classroom (Group 14)
- **Verification Date:** 2026-12-13
- **Environment:** Local Windows (Node.js, PostgreSQL, Redis, Chromium via Playwright)
- **Overall Result:** **PASS (100% — 28/28 Backend Integration Tests + 6/6 E2E Tests)**

---

## 1. Automated Test Execution Summary

| Test Layer | Framework / Command | Suites / Specs | Passed | Failed | Execution Time |
| :--- | :--- | :---: | :---: | :---: | :---: |
| **Backend Unit & Integration** | Jest + Supertest (`cd backend && npm test`) | 2 suites (`auth-rbac.test.js`, `core-lms-integration.test.js`) | **28** | 0 | 37.21 s |
| **Frontend End-to-End (E2E)** | Playwright Chromium (`cd frontend && npx playwright test`) | 6 specs (`frontend/e2e/lms-e2e.spec.js`) | **6** | 0 | 1.3 min |
| **Real-Time Load & Sync Benchmark** | Socket.io + Yjs + Fabric.js (`backend/logs/classroom-benchmark-summary.md`) | 4 concurrent clients + 5s disconnect recovery | **PASS** | 0 | — |

---

## 2. E2E User Story & Acceptance Coverage (`lms-e2e.spec.js`)

| # | Test Scenario | Covered Requirement | Duration | Result |
| :---: | :--- | :--- | :---: | :---: |
| 1 | Performance & Responsive UI (Desktop `1280x800` & Mobile `390x844`) | Page load `<= 3000 ms`, no horizontal overflow, zero `pageerror` | 5.0 s | **PASS** |
| 2 | **US2:** Instructor creates course, adds chapter + 2 lessons & publishes | Course authoring, curriculum structure, catalog visibility | 11.5 s | **PASS** |
| 3 | **US3:** Student enrolls, completes lessons (`50% -> 100%`), XSS comment & My Learning | Enrollment, progress persistence, resume learning, XSS sanitization | 10.4 s | **PASS** |
| 4 | **US4:** Timed auto-graded Quiz (`100/100`), File Assignment, Instructor grading (`92/100`) & Notification | Quiz timer & auto-grading, manual grading, notification bell | 20.0 s | **PASS** |
| 5 | **US1:** 2 concurrent users collaborate in Live Classroom + unenrolled student blocked | Real-time Socket.io sync, DB persistence, WebSocket RBAC `403` | 18.6 s | **PASS** |
| 6 | RBAC UI & Admin Console + cleanup | Student blocked on `/admin` & `/instructor`; Admin `admin_logs` & soft-delete | 9.0 s | **PASS** |

---

## 3. Performance & Real-Time Metrics

### 3.1 Frontend Page Load Time & Responsive Check (Target: `<= 3000 ms`)

| Viewport | Route | Measured Load Time | Target | Horizontal Overflow | Console/Page Errors | Status |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| Desktop (`1280x800`) | `/` (Course Catalog) | **472 ms** | `<= 3000 ms` | None | 0 | **PASS** |
| Desktop (`1280x800`) | `/login` | **107 ms** | `<= 3000 ms` | None | 0 | **PASS** |
| Mobile (`390x844`) | `/` (Course Catalog) | **464 ms** | `<= 3000 ms` | None | 0 | **PASS** |
| Mobile (`390x844`) | `/login` | **89 ms** | `<= 3000 ms` | None | 0 | **PASS** |

### 3.2 Real-Time WebSocket Sync Latency (Target: `<= 1000 ms`)
Source: `backend/logs/classroom-benchmark-summary.md` (4 concurrent clients)

| Metric | Measured Value | Target | Status |
| :--- | :--- | :---: | :---: |
| **Overall WebSocket Sync Latency** | Min: 0.96 ms, **Avg: 4.16 ms**, P95: 7.10 ms, Max: **14.46 ms** | `<= 1000 ms` | **PASS** |
| **Fabric.js Whiteboard Sync** | Avg: **4.42 ms**, P95: 7.22 ms | `< 100 ms` | **PASS** |
| **Yjs CRDT Code Sync** | Avg: **3.86 ms**, P95: 6.44 ms | `< 100 ms` | **PASS** |
| **Multi-Client Convergence & Recovery** | 100% convergence (50 strokes, 1252 chars); recovered after 5.08 s disconnect | 100% | **PASS** |

---

## 4. Security & Data Integrity Audit

| Control | Implementation Verified | Verification Method | Status |
| :--- | :--- | :--- | :---: |
| **XSS Prevention (Markdown & Comments)** | `DOMPurify.sanitize` in `frontend/src/utils/sanitize.js` (`renderSafeMarkdown`) and `LessonInteractionSection.jsx` (`ALLOWED_TAGS: []`) | Static code scan + E2E `<script>alert("xss")</script>` payload test | **PASS** |
| **Authentication & Token Protection** | `bcrypt` password hashing + JWT stored in `HttpOnly` cookie; 30s single-use Redis `socket-ticket` | `tests/auth-rbac.test.js` + E2E login flows | **PASS** |
| **Strict RBAC (API, UI & WebSocket)** | Role guards on `/admin`, `/instructor`, grading APIs, and Socket.io course enrollment check | `tests/core-lms-integration.test.js` + E2E Tests 5 & 6 | **PASS** |
| **Soft Delete & Audit Logging** | `isDeleted = true` enforced via PostgreSQL `BEFORE DELETE` triggers; `admin_logs` records admin actions | `tests/core-lms-integration.test.js` + E2E Test 6 | **PASS** |
| **SQL Injection Protection** | Parameterized queries via Prisma ORM (`@prisma/client`) across all backend services | Static code review + API integration tests | **PASS** |

---

## 5. Defects Found & Fixed During QA Verification

1. **Report resolution constraint violation (`chk_reports_resolved_by`):** Added missing `resolved_by` column to `model reports` in `backend/prisma/schema.prisma` and populated `resolved_by: adminId` in `backend/src/services/interaction.service.js`.
2. **Assessment detail race condition:** Added request sequence tracking (`detailReqSeqRef`) in `frontend/src/pages/assessments/AssessmentPage.jsx` so stale responses cannot overwrite newly selected assessments.
3. **Local WebSocket fallback URL:** Updated `frontend/src/services/socket.js` to default to `http://localhost:5000` in Vite `DEV` mode while preserving the Render production fallback for builds.