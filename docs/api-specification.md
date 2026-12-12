# API & WebSocket Specification — Online Learning Platform (Group 14)

- **Base URL (Production via Vercel Rewrite):** `https://dath-cnpm-frontend.vercel.app/api`
- **Base URL (Direct Render Backend):** `https://dath-cnpm-ru1s.onrender.com/api`
- **Health Check:** `GET https://dath-cnpm-ru1s.onrender.com/health`
- **Authentication:** `HttpOnly`, `Secure`, `SameSite=Lax` JWT cookie (`access_token`) issued on login; WebSocket authenticated via single-use Redis ticket (30s TTL).
- **Rate Limiting:** Express `authLimiter` applied to `/api/auth/*`.

---

## 1. Authentication & User Profile (`auth.routes.js`)

| Method | Endpoint | Auth / Role | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/health` | Public | Server liveness check (`{ status: "ok", timestamp }`). |
| `POST` | `/api/auth/register` | Public (Zod) | Register a new account (strictly defaults role to `student`; blocks privilege escalation). |
| `POST` | `/api/auth/login` | Public (Zod) | Verify credentials with `bcrypt`, reject banned users (`403`), set `HttpOnly` JWT cookie. |
| `POST` | `/api/auth/logout` | Public | Clear `access_token` cookie. |
| `POST` | `/api/auth/forgot-password` | Public (Zod) | Generate SHA-256 hashed password-reset token (15-min TTL). |
| `POST` | `/api/auth/reset-password` | Public (Zod) | Validate single-use reset token and update hashed password. |
| `GET` | `/api/users/profile` | `verifyToken` | Retrieve authenticated user profile and role metadata. |
| `PUT` | `/api/users/profile` | `verifyToken` (Zod) | Update user full name, bio, or avatar URL (blocks role mutation). |
| `GET` | `/api/auth/socket-ticket` | `verifyToken` | Issue a 30-second single-use Redis ticket for Socket.io handshake. |

---

## 2. Course Catalog, Curriculum Authoring & Reviews (`course.routes.js`)

| Method | Endpoint | Auth / Role | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/categories` | Public | List active course categories. |
| `GET` | `/api/courses` | Public | List published courses with keyword search, category filter, and pagination. |
| `GET` | `/api/courses/:id` | Public | Retrieve full course details, syllabus (chapters/lessons), prerequisites, and instructor info. |
| `POST` | `/api/courses` | `instructor`, `admin` | Create a new course (draft or published). |
| `PUT` | `/api/courses/:id` | `instructor`, `admin` | Update course metadata or publish/unpublish status. |
| `DELETE` | `/api/courses/:id` | `instructor`, `admin` | Soft-delete course (`isDeleted = true`). |
| `POST` | `/api/courses/:courseId/chapters` | `instructor`, `admin` | Add a chapter to a course curriculum. |
| `POST` | `/api/chapters/:chapterId/lessons` | `instructor`, `admin` | Add a lesson inside a chapter. |
| `POST` | `/api/lessons/:lessonId/materials` | `instructor`, `admin` | Attach video embed or Markdown text reading material to a lesson. |
| `GET` | `/api/courses/:courseId/assessments` | `verifyToken` | List quizzes and file-upload assignments belonging to a course. |
| `POST` | `/api/courses/:courseId/assessments` | `instructor`, `admin` | Author a timed quiz (with questions/answers) or file-upload assignment. |
| `GET` | `/api/assessments/:id/submissions` | `instructor`, `admin` | List all student submissions for an assessment for grading. |
| `GET` | `/api/courses/:courseId/reviews` | Public | Retrieve course ratings and student reviews. |
| `POST` | `/api/courses/:courseId/reviews` | `verifyToken` | Create or update (upsert) the authenticated learner's review for a course. |

---

## 3. Enrollment & Learning Progress (`enrollment.routes.js`)

| Method | Endpoint | Auth / Role | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/enrollments/me` | `verifyToken` | Retrieve active and completed courses with progress percentage and `last_lesson_id`. |
| `POST` | `/api/courses/:courseId/enroll` | `verifyToken` | Enroll or re-enroll idempotently via atomic `UPSERT` on `(user_id, course_id)`. |
| `POST` | `/api/enrollments` | `verifyToken` | Alias endpoint for idempotent course enrollment. |
| `DELETE` | `/api/courses/:courseId/enroll` | `verifyToken` | Leave course (`status = 'left'`). |
| `POST` | `/api/lessons/:lessonId/progress` | `verifyToken` | Mark lesson completed/updated and recalculate `enrollments.progress_percent`. |
| `PUT` | `/api/progress/:lessonId` | `verifyToken` | Alias endpoint for lesson progress update and resume tracking. |

---

## 4. Assessments, Submissions & Grading (`assessment.routes.js`)

| Method | Endpoint | Auth / Role | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/assessments/:id` | `verifyToken` | Fetch assessment metadata, time limit, and quiz questions (correct answers hidden from students). |
| `POST` | `/api/assessments/:id/submit-quiz` | `verifyToken` | Submit quiz answers and return immediate server-side auto-graded score. |
| `POST` | `/api/assessments/:id/submit-file` | `verifyToken` | Submit file-upload assignment payload/URL for manual instructor grading. |
| `PUT` | `/api/assessments/submissions/:submission_id/grade` | `instructor` | Grade a student submission, attach written feedback, and trigger grade notification. |
| `GET` | `/api/users/me/submissions` | `verifyToken` | View authenticated student's submission history, scores, and instructor feedback. |

---

## 5. Interaction, Notifications & Admin Console (`interaction.routes.js`)

| Method | Endpoint | Auth / Role | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/lessons/:id/comments` | `verifyToken` | List Q&A comments for a lesson. |
| `POST` | `/api/lessons/:id/comments` | `verifyToken` | Post a new comment/reply (sanitized against XSS on client via `DOMPurify`). |
| `DELETE` | `/api/comments/:id` | `verifyToken` | Soft-delete comment (author or admin). |
| `GET` | `/api/courses/:id/reviews` | Public | List course reviews. |
| `POST` | `/api/courses/:id/reviews` | `verifyToken` | Upsert course review. |
| `POST` | `/api/reports` | `verifyToken` | Submit a violation report against inappropriate content. |
| `GET` | `/api/notifications` | `verifyToken` | Fetch user notifications (grades, course updates, moderation alerts). |
| `PUT` / `POST` | `/api/notifications/read-all` | `verifyToken` | Mark all notifications as read. |
| `PUT` / `PATCH` | `/api/notifications/:id/read` | `verifyToken` | Mark a single notification as read. |
| `GET` | `/api/admin/stats` | `admin` | Platform-wide KPIs (users, courses, enrollments, completion metrics). |
| `GET` | `/api/admin/users` | `admin` | List platform users and account statuses. |
| `PUT` / `PATCH` | `/api/admin/users/:id/status` | `admin` | Activate or ban a user account and record entry in `admin_logs`. |
| `GET` | `/api/admin/courses` | `admin` | List all courses (published, draft, or moderated). |
| `PUT` | `/api/admin/courses/:id/status` | `admin` | Approve/publish or hide a course and record entry in `admin_logs`. |
| `DELETE` | `/api/admin/courses/:id` | `admin` | Admin soft-delete of a course (`isDeleted = true`) logged to `admin_logs`. |
| `GET` | `/api/admin/reports` | `admin` | List user violation reports and resolution states. |
| `PUT` / `PATCH` | `/api/admin/reports/:id` | `admin` | Resolve/dismiss report (`resolved_by = adminId`) and log to `admin_logs`. |
| `GET` | `/api/admin/logs` | `admin` | Inspect append-only administrative audit logs (`admin_logs`). |

---

## 6. Real-Time Collaborative Classroom WebSocket Events (`classroom.socket.js`)

| Event Name | Direction | Payload Summary | Behavior |
| :--- | :--- | :--- | :--- |
| `connect` (handshake) | Client -> Server | `auth: { ticket }` | Consumes single-use Redis ticket (`GET` & `DEL`); rejects invalid/expired tickets. |
| `room:join` | Client -> Server | `{ courseId }` | Verifies active enrollment in PostgreSQL for students (`403` if unenrolled); joins Socket.io room. |
| `room:state-sync` | Server -> Client | `{ whiteboard, yjsState, notesSnapshot }` | Hydrates joining/reconnecting client from Redis buffer or latest PostgreSQL `sessions` snapshot. |
| `whiteboard:draw` | Bi-directional | Fabric.js vector stroke JSON | Appends stroke to Redis list `room:<id>:whiteboard` (24h TTL) and broadcasts to peers. |
| `code:yjs-update` | Bi-directional | Binary Yjs CRDT delta update | Merges concurrent edits conflict-free, updates Redis Yjs buffer, and broadcasts delta. |
| `code:cursor-update` | Bi-directional | `{ userId, line, column }` | Synchronizes live participant cursor presence in Monaco Editor. |
| `notes:update` | Bi-directional | `{ notesSnapshot }` | Syncs shared session notes across all active room participants. |
| `room:end-session` | Client -> Server | `{ codeSnapshot, notesSnapshot }` | Flushes Redis whiteboard strokes + code + notes into PostgreSQL `sessions` table. |

---

## 7. Relational Data Model Summary (19 PostgreSQL Tables)

1. **Identity & RBAC:** `roles`, `users`
2. **Course Content:** `categories`, `courses`, `chapters`, `lessons`, `materials`
3. **Learning & Progress:** `enrollments`, `progress`
4. **Assessments:** `assessments`, `questions`, `answers`, `submissions`
5. **Social & Moderation:** `comments`, `notifications`, `reports`, `reviews`
6. **Administration:** `admin_logs`
7. **Real-Time Classroom:** `sessions`