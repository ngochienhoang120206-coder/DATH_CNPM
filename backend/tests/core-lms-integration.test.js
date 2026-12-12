const path = require('path');
const http = require('http');
const bcrypt = require('bcryptjs');
const request = require('supertest');
const { Server } = require('socket.io');
const { io: ioClient } = require('socket.io-client');

require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });

if (!process.env.DATABASE_URL) {
  throw new Error(
    'Missing DATABASE_URL. Please configure backend/.env (or root .env) before running tests.'
  );
}

if (!process.env.JWT_SECRET && !process.env.ACCESS_TOKEN_SECRET) {
  process.env.JWT_SECRET = 'jest_local_test_jwt_secret_not_for_production';
}

const app = require('../src/app');
const prisma = require('../src/config/db');
const redis = require('../src/config/redis');
const initClassroomSocket = require('../src/sockets/classroom.socket');

jest.setTimeout(30000);

const extractCookie = (res) => {
  const cookies = res.headers['set-cookie'] || [];
  return cookies.find((c) => c.startsWith('access_token=')) || '';
};

describe('Issue #21 — Core LMS Integration, Soft Delete, Audit Logs & WebSocket RBAC', () => {
  const uniqueSuffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
  const tempStudentEmail = `issue21.student.${uniqueSuffix}@test.edu.vn`;
  const tempStudentPassword = 'TestPassword@123';

  let tempStudentId = null;
  let studentCookie = '';
  let instructorCookie = '';
  let adminCookie = '';

  let testCourseId = null;
  let testChapterId = null;
  let lesson1Id = null;
  let lesson2Id = null;
  let quizId = null;
  let quizCorrectAnswerId = null;
  let quizWrongAnswerId = null;
  let quizQuestion1Id = null;
  let quizQuestion2Id = null;
  let assignmentId = null;
  let fileSubmissionId = null;
  let testCommentId = null;
  let testReportId = null;

  let socketServer = null;
  let ioInstance = null;
  let socketBaseUrl = '';

  beforeAll(async () => {
    // 1. Login seeded Instructor & Admin accounts
    const instRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'instructor@demo.edu.vn', password: 'Demo@12345' });
    expect(instRes.status).toBe(200);
    instructorCookie = extractCookie(instRes);
    expect(instructorCookie).toContain('access_token=');

    const adminRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'admin@demo.edu.vn', password: 'Demo@12345' });
    expect(adminRes.status).toBe(200);
    adminCookie = extractCookie(adminRes);
    expect(adminCookie).toContain('access_token=');

    // 2. Spin up ephemeral HTTP + Socket.io server for WebSocket RBAC verification
    socketServer = http.createServer(app);
    ioInstance = new Server(socketServer, { cors: { origin: '*', credentials: true } });
    initClassroomSocket(ioInstance);

    await new Promise((resolve) => {
      socketServer.listen(0, '127.0.0.1', () => {
        const { port } = socketServer.address();
        socketBaseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    // Clean up Socket.io & HTTP server
    if (ioInstance) {
      await new Promise((resolve) => ioInstance.close(resolve));
    }
    if (socketServer && socketServer.listening) {
      await new Promise((resolve) => socketServer.close(resolve));
    }

    // Clean up test data in PostgreSQL (respecting FK order)
    try {
      const targetIds = [testCourseId, tempStudentId, testCommentId, testReportId].filter(Boolean);
      if (targetIds.length > 0) {
        await prisma.admin_logs.deleteMany({
          where: { target_id: { in: targetIds } }
        });
      }
      if (tempStudentId) {
        await prisma.notifications.deleteMany({ where: { user_id: tempStudentId } });
        await prisma.reports.deleteMany({ where: { reporter_id: tempStudentId } });
      }
      if (testCourseId) {
        await prisma.courses.deleteMany({ where: { id: testCourseId } });
      }
      if (tempStudentId) {
        await prisma.users.deleteMany({ where: { id: tempStudentId } });
      }
    } catch (_err) {
      // Ignore cleanup errors if a prior test aborted early
    }

    // Clean up temporary Redis keys
    if (testCourseId) {
      await redis
        .del(
          `room:${testCourseId}:whiteboard`,
          `room:${testCourseId}:yjs`,
          `room:${testCourseId}:notes`
        )
        .catch(() => {});
    }

    await prisma.$disconnect().catch(() => {});
    await redis.quit().catch(() => {});
  });

  // =========================================================================
  // 1. AUTHENTICATION: REGISTRATION, BCRYPT HASHING & HTTPONLY COOKIE
  // =========================================================================
  test('1. Register stores bcrypt-hashed password in DB (never plaintext) and login sets HttpOnly cookie', async () => {
    const regRes = await request(app).post('/api/auth/register').send({
      fullName: 'Issue21 Test Student',
      email: tempStudentEmail,
      password: tempStudentPassword
    });

    expect(regRes.status).toBe(201);
    expect(regRes.body.success).toBe(true);
    tempStudentId = regRes.body.data.id;
    expect(tempStudentId).toBeTruthy();

    const dbUser = await prisma.users.findUnique({ where: { id: tempStudentId } });
    expect(dbUser).toBeTruthy();
    expect(dbUser.password).not.toBe(tempStudentPassword);
    expect(dbUser.password).toMatch(/^\$2[aby]\$/);
    const hashMatches = await bcrypt.compare(tempStudentPassword, dbUser.password);
    expect(hashMatches).toBe(true);

    const loginRes = await request(app).post('/api/auth/login').send({
      email: tempStudentEmail,
      password: tempStudentPassword
    });

    expect(loginRes.status).toBe(200);
    studentCookie = extractCookie(loginRes);
    expect(studentCookie).toContain('access_token=');
    expect(studentCookie.toLowerCase()).toContain('httponly');
  });

  // =========================================================================
  // 2. COURSE CRUD: DRAFT COURSE, CHAPTER, LESSONS, MATERIALS & PUBLISHING
  // =========================================================================
  test('2. Instructor creates structured draft course (chapter, 2 lessons, video/text materials)', async () => {
    const courseRes = await request(app)
      .post('/api/courses')
      .set('Cookie', instructorCookie)
      .send({
        title: `Automated Test Course ${uniqueSuffix}`,
        description: 'Integration test course covering CRUD and progress tracking.',
        prerequisites: 'Basic JavaScript',
        is_published: false
      });

    expect([200, 201]).toContain(courseRes.status);
    expect(courseRes.body.success).toBe(true);
    testCourseId = courseRes.body.data.id;
    expect(courseRes.body.data.is_published).toBe(false);

    const chapterRes = await request(app)
      .post(`/api/courses/${testCourseId}/chapters`)
      .set('Cookie', instructorCookie)
      .send({ title: 'Chapter 1: Foundations' });
    expect([200, 201]).toContain(chapterRes.status);
    testChapterId = chapterRes.body.data.id;

    const l1Res = await request(app)
      .post(`/api/chapters/${testChapterId}/lessons`)
      .set('Cookie', instructorCookie)
      .send({ title: 'Lesson 1: Video Overview' });
    expect([200, 201]).toContain(l1Res.status);
    lesson1Id = l1Res.body.data.id;

    const m1Res = await request(app)
      .post(`/api/lessons/${lesson1Id}/materials`)
      .set('Cookie', instructorCookie)
      .send({
        type: 'video',
        title: 'Intro Video',
        url: 'https://www.youtube.com/embed/dQw4w9WgXcQ',
        duration_seconds: 300
      });
    expect([200, 201]).toContain(m1Res.status);

    const l2Res = await request(app)
      .post(`/api/chapters/${testChapterId}/lessons`)
      .set('Cookie', instructorCookie)
      .send({ title: 'Lesson 2: Reading Notes' });
    expect([200, 201]).toContain(l2Res.status);
    lesson2Id = l2Res.body.data.id;

    const m2Res = await request(app)
      .post(`/api/lessons/${lesson2Id}/materials`)
      .set('Cookie', instructorCookie)
      .send({
        type: 'text',
        title: 'Markdown Notes',
        content: '## Architecture\n- REST API + WebSocket'
      });
    expect([200, 201]).toContain(m2Res.status);
  });

  test('3. Unpublished course is hidden from public catalog and blocks student enrollment (403)', async () => {
    const publicCatalog = await request(app).get(`/api/courses?search=${uniqueSuffix}`);
    expect(publicCatalog.status).toBe(200);
    const found = (publicCatalog.body.data || []).some((c) => c.id === testCourseId);
    expect(found).toBe(false);

    const enrollDraftRes = await request(app)
      .post(`/api/courses/${testCourseId}/enroll`)
      .set('Cookie', studentCookie);
    expect(enrollDraftRes.status).toBe(403);
  });

  test('4. Instructor publishes course and it becomes visible in public catalog', async () => {
    const publishRes = await request(app)
      .put(`/api/courses/${testCourseId}`)
      .set('Cookie', instructorCookie)
      .send({ is_published: true });
    expect(publishRes.status).toBe(200);
    expect(publishRes.body.data.is_published).toBe(true);

    const publicCatalog = await request(app).get(`/api/courses?search=${uniqueSuffix}`);
    expect(publicCatalog.status).toBe(200);
    const found = (publicCatalog.body.data || []).some((c) => c.id === testCourseId);
    expect(found).toBe(true);
  });

  // =========================================================================
  // 3. WEBSOCKET RBAC: BLOCK UNENROLLED STUDENT
  // =========================================================================
  test('5. WebSocket RBAC blocks unenrolled student from joining live classroom', async () => {
    const ticketRes = await request(app)
      .get('/api/auth/socket-ticket')
      .set('Cookie', studentCookie);
    expect(ticketRes.status).toBe(200);
    const ticket = ticketRes.body.data.ticket;
    expect(ticket).toBeTruthy();

    const roomError = await new Promise((resolve, reject) => {
      const client = ioClient(socketBaseUrl, {
        auth: { ticket },
        transports: ['websocket'],
        reconnection: false
      });

      const timer = setTimeout(() => {
        client.disconnect();
        reject(new Error('Timed out waiting for room:error on unenrolled student'));
      }, 8000);

      client.on('connect', () => {
        client.emit('room:join', { sessionId: testCourseId, courseId: testCourseId });
      });

      client.on('room:error', (payload) => {
        clearTimeout(timer);
        client.disconnect();
        resolve(payload);
      });

      client.on('room:state-sync', () => {
        clearTimeout(timer);
        client.disconnect();
        reject(new Error('Unenrolled student was mistakenly allowed into classroom'));
      });
    });

    expect(roomError.message).toMatch(/forbidden|not enrolled/i);
  });

  // =========================================================================
  // 4. ENROLLMENT, PROGRESS CALCULATION (0% -> 50% -> 100%) & RESUME LEARNING
  // =========================================================================
  test('6. Student enrolls, joins WebSocket classroom, tracks progress (50% -> 100%) and re-enrolls via UPSERT', async () => {
    const enrollRes = await request(app)
      .post(`/api/courses/${testCourseId}/enroll`)
      .set('Cookie', studentCookie);
    expect([200, 201]).toContain(enrollRes.status);
    expect(enrollRes.body.data.status).toBe('enrolled');
    expect(Number(enrollRes.body.data.progress_percent)).toBe(0);

    // Enrolled student is now allowed to join WebSocket classroom
    const ticketRes = await request(app)
      .get('/api/auth/socket-ticket')
      .set('Cookie', studentCookie);
    const ticket = ticketRes.body.data.ticket;

    const syncedPayload = await new Promise((resolve, reject) => {
      const client = ioClient(socketBaseUrl, {
        auth: { ticket },
        transports: ['websocket'],
        reconnection: false
      });

      const timer = setTimeout(() => {
        client.disconnect();
        reject(new Error('Timed out waiting for room:state-sync for enrolled student'));
      }, 8000);

      client.on('connect', () => {
        client.emit('room:join', { sessionId: testCourseId, courseId: testCourseId });
      });

      client.on('room:state-sync', (payload) => {
        clearTimeout(timer);
        client.disconnect();
        resolve(payload);
      });

      client.on('room:error', (err) => {
        clearTimeout(timer);
        client.disconnect();
        reject(new Error(`Unexpected room:error: ${err?.message}`));
      });
    });
    expect(syncedPayload.sessionId).toBe(testCourseId);

    // Complete Lesson 1 -> 50% progress & last_lesson_id saved
    const p1Res = await request(app)
      .post(`/api/lessons/${lesson1Id}/progress`)
      .set('Cookie', studentCookie)
      .send({ is_completed: true, last_position_seconds: 95 });
    expect(p1Res.status).toBe(200);
    expect(Number(p1Res.body.data.progress_percent)).toBe(50);
    expect(p1Res.body.data.last_lesson_id).toBe(lesson1Id);
    expect(p1Res.body.data.status).toBe('enrolled');

    // Complete Lesson 2 -> 100% progress & status completed
    const p2Res = await request(app)
      .post(`/api/lessons/${lesson2Id}/progress`)
      .set('Cookie', studentCookie)
      .send({ is_completed: true, last_position_seconds: 120 });
    expect(p2Res.status).toBe(200);
    expect(Number(p2Res.body.data.progress_percent)).toBe(100);
    expect(p2Res.body.data.last_lesson_id).toBe(lesson2Id);
    expect(p2Res.body.data.status).toBe('completed');

    // Leave course & re-enroll idempotently via UPSERT
    const leaveRes = await request(app)
      .delete(`/api/courses/${testCourseId}/enroll`)
      .set('Cookie', studentCookie);
    expect(leaveRes.status).toBe(200);
    expect(leaveRes.body.data.status).toBe('left');

    const reEnrollRes = await request(app)
      .post(`/api/courses/${testCourseId}/enroll`)
      .set('Cookie', studentCookie);
    expect([200, 201]).toContain(reEnrollRes.status);
    expect(reEnrollRes.body.data.status).toBe('enrolled');
  });

  // =========================================================================
  // 5. ASSESSMENTS: AUTO-GRADED QUIZ, FILE UPLOAD SECURITY & INSTRUCTOR GRADING
  // =========================================================================
  test('7. Auto-graded quiz hides is_correct from client and scores accurately on server', async () => {
    const dueAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const createQuizRes = await request(app)
      .post(`/api/courses/${testCourseId}/assessments`)
      .set('Cookie', instructorCookie)
      .send({
        type: 'quiz',
        title: 'Integration Quiz 1',
        time_limit_minutes: 10,
        due_at: dueAt,
        max_attempts: 3,
        pass_score: 50,
        questions: [
          {
            content: 'What protocol powers Socket.io full-duplex sync?',
            points: 50,
            answers: [
              { content: 'WebSocket', is_correct: true },
              { content: 'FTP', is_correct: false }
            ]
          },
          {
            content: 'Which library provides CRDT text merging?',
            points: 50,
            answers: [
              { content: 'Yjs', is_correct: true },
              { content: 'Moment.js', is_correct: false }
            ]
          }
        ]
      });

    expect([200, 201]).toContain(createQuizRes.status);
    quizId = createQuizRes.body.data.id;

    // Fetch quiz as student and verify is_correct is strictly omitted
    const fetchQuizRes = await request(app)
      .get(`/api/assessments/${quizId}`)
      .set('Cookie', studentCookie);
    expect(fetchQuizRes.status).toBe(200);
    const questions = fetchQuizRes.body.data.questions;
    expect(questions).toHaveLength(2);
    questions.forEach((q) => {
      q.answers.forEach((a) => {
        expect(a).not.toHaveProperty('is_correct');
      });
    });

    quizQuestion1Id = questions[0].id;
    quizQuestion2Id = questions[1].id;
    quizCorrectAnswerId = questions[0].answers.find((a) => a.content === 'WebSocket').id;
    quizWrongAnswerId = questions[1].answers.find((a) => a.content === 'Moment.js').id;

    // Submit 1 correct + 1 wrong -> expect exact score 50
    const submitRes = await request(app)
      .post(`/api/assessments/${quizId}/submit-quiz`)
      .set('Cookie', studentCookie)
      .send({
        answers: {
          [quizQuestion1Id]: quizCorrectAnswerId,
          [quizQuestion2Id]: quizWrongAnswerId
        }
      });

    expect([200, 201]).toContain(submitRes.status);
    expect(Number(submitRes.body.data.score)).toBe(50);
    expect(submitRes.body.data.correctCount).toBe(1);
    expect(submitRes.body.data.passed).toBe(true);
  });

  test('8. File assignment rejects unsafe URL, allows valid URL, blocks student grading (403) and grades as Instructor', async () => {
    const dueAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const createAssRes = await request(app)
      .post(`/api/courses/${testCourseId}/assessments`)
      .set('Cookie', instructorCookie)
      .send({
        type: 'file_upload',
        title: 'Integration Assignment 1',
        description: 'Submit your architecture report link.',
        due_at: dueAt,
        max_attempts: 3,
        pass_score: 60
      });

    expect([200, 201]).toContain(createAssRes.status);
    expect(createAssRes.body.data.type).toBe('file_upload');
    assignmentId = createAssRes.body.data.id;

    // Malicious javascript: URL must be rejected
    const xssFileRes = await request(app)
      .post(`/api/assessments/${assignmentId}/submit-file`)
      .set('Cookie', studentCookie)
      .send({ file_url: 'javascript:alert(document.cookie)' });
    expect(xssFileRes.status).toBe(400);

    // Valid HTTPS URL succeeds
    const validFileRes = await request(app)
      .post(`/api/assessments/${assignmentId}/submit-file`)
      .set('Cookie', studentCookie)
      .send({ file_url: 'https://github.com/ngochienhoang120206-coder/DATH_CNPM' });
    expect([200, 201]).toContain(validFileRes.status);
    fileSubmissionId = validFileRes.body.data.id;

    // Student cannot grade their own submission (403)
    const studentGradeRes = await request(app)
      .put(`/api/assessments/submissions/${fileSubmissionId}/grade`)
      .set('Cookie', studentCookie)
      .send({ score: 100, feedback: 'Self grading attempt' });
    expect(studentGradeRes.status).toBe(403);

    // Course Instructor grades submission -> succeeds & notifies student
    const instGradeRes = await request(app)
      .put(`/api/assessments/submissions/${fileSubmissionId}/grade`)
      .set('Cookie', instructorCookie)
      .send({ score: 95, feedback: 'Well-structured architecture report!' });
    expect(instGradeRes.status).toBe(200);
    expect(Number(instGradeRes.body.data.score)).toBe(95);
    expect(instGradeRes.body.data.feedback).toBe('Well-structured architecture report!');

    // Student sees graded submission in history and receives grade_released notification
    const historyRes = await request(app)
      .get('/api/users/me/submissions')
      .set('Cookie', studentCookie);
    expect(historyRes.status).toBe(200);
    const gradedEntry = historyRes.body.data.find((s) => s.id === fileSubmissionId);
    expect(gradedEntry).toBeTruthy();
    expect(Number(gradedEntry.score)).toBe(95);

    const notifRes = await request(app)
      .get('/api/notifications')
      .set('Cookie', studentCookie);
    expect(notifRes.status).toBe(200);
    const hasGradeNotif = (notifRes.body.data || []).some(
      (n) => n.type === 'grade_released' && n.message.includes('95/100')
    );
    expect(hasGradeNotif).toBe(true);
  });

  // =========================================================================
  // 6. INTERACTION XSS SANITIZATION, ADMIN RBAC & AUDIT LOGGING
  // =========================================================================
  test('9. Lesson comment strips XSS <script> tags, violation report works and non-admin is blocked from /api/admin/*', async () => {
    const commentRes = await request(app)
      .post(`/api/lessons/${lesson1Id}/comments`)
      .set('Cookie', studentCookie)
      .send({ content: '<script>alert("xss")</script>Great explanation on WebSockets!' });
    expect([200, 201]).toContain(commentRes.status);
    testCommentId = commentRes.body.data.id;
    expect(commentRes.body.data.content).not.toContain('<script>');
    expect(commentRes.body.data.content).toContain('Great explanation on WebSockets!');

    const reportRes = await request(app)
      .post('/api/reports')
      .set('Cookie', studentCookie)
      .send({
        comment_id: testCommentId,
        course_id: testCourseId,
        reason: 'Automated moderation verification report'
      });
    expect([200, 201]).toContain(reportRes.status);
    testReportId = reportRes.body.data.id;

    // Student must receive 403 Forbidden on Admin endpoints
    const forbiddenStats = await request(app).get('/api/admin/stats').set('Cookie', studentCookie);
    expect(forbiddenStats.status).toBe(403);
    const forbiddenLogs = await request(app).get('/api/admin/logs').set('Cookie', studentCookie);
    expect(forbiddenLogs.status).toBe(403);
  });

  test('10. Admin ban/unban user and report resolution record immutable entries in admin_logs', async () => {
    // Ban temporary student
    const banRes = await request(app)
      .put(`/api/admin/users/${tempStudentId}/status`)
      .set('Cookie', adminCookie)
      .send({ status: 'banned' });
    expect(banRes.status).toBe(200);
    expect(banRes.body.data.status).toBe('banned');

    // Banned student must be rejected on login (403)
    const bannedLoginRes = await request(app).post('/api/auth/login').send({
      email: tempStudentEmail,
      password: tempStudentPassword
    });
    expect(bannedLoginRes.status).toBe(403);

    // Unban temporary student
    const unbanRes = await request(app)
      .put(`/api/admin/users/${tempStudentId}/status`)
      .set('Cookie', adminCookie)
      .send({ status: 'active' });
    expect(unbanRes.status).toBe(200);
    expect(unbanRes.body.data.status).toBe('active');

    // Resolve violation report
    const resolveRes = await request(app)
      .put(`/api/admin/reports/${testReportId}`)
      .set('Cookie', adminCookie)
      .send({ status: 'resolved' });
    expect(resolveRes.status).toBe(200);
    expect(resolveRes.body.data.status).toBe('resolved');

    // Verify immutable admin_logs recorded BAN_USER, UNBAN_USER and RESOLVE_REPORT
    const logsRes = await request(app).get('/api/admin/logs').set('Cookie', adminCookie);
    expect(logsRes.status).toBe(200);
    const actionsForTargets = (logsRes.body.data || [])
      .filter((l) => [tempStudentId, testReportId].includes(l.target_id))
      .map((l) => l.action);

    expect(actionsForTargets).toEqual(
      expect.arrayContaining(['BAN_USER', 'UNBAN_USER', 'RESOLVE_REPORT'])
    );
  });

  // =========================================================================
  // 7. SOFT DELETE POLICY VERIFICATION (isDeleted = true, HIDDEN FROM STUDENTS)
  // =========================================================================
  test('11. Soft Delete sets isDeleted = true in DB and hides deleted comments & courses from student queries', async () => {
    // 1. Soft-delete comment
    const delCommentRes = await request(app)
      .delete(`/api/comments/${testCommentId}`)
      .set('Cookie', studentCookie);
    expect(delCommentRes.status).toBe(200);

    const dbComment = await prisma.comments.findUnique({ where: { id: testCommentId } });
    expect(dbComment).toBeTruthy();
    expect(dbComment.isDeleted).toBe(true);
    expect(dbComment.deletedAt).toBeTruthy();

    const lessonCommentsRes = await request(app)
      .get(`/api/lessons/${lesson1Id}/comments`)
      .set('Cookie', studentCookie);
    expect(lessonCommentsRes.status).toBe(200);
    const commentStillVisible = (lessonCommentsRes.body.data || []).some(
      (c) => c.id === testCommentId
    );
    expect(commentStillVisible).toBe(false);

    // 2. Admin soft-deletes course
    const delCourseRes = await request(app)
      .delete(`/api/admin/courses/${testCourseId}`)
      .set('Cookie', adminCookie);
    expect(delCourseRes.status).toBe(200);

    // DB record remains with isDeleted = true (not physically destroyed)
    const dbCourse = await prisma.courses.findUnique({ where: { id: testCourseId } });
    expect(dbCourse).toBeTruthy();
    expect(dbCourse.isDeleted).toBe(true);
    expect(dbCourse.deletedAt).toBeTruthy();

    // Admin audit log recorded DELETE_COURSE
    const deleteCourseLog = await prisma.admin_logs.findFirst({
      where: { action: 'DELETE_COURSE', target_id: testCourseId }
    });
    expect(deleteCourseLog).toBeTruthy();

    // Deleted course MUST NOT appear in student catalog, detail, or enrollments
    const catalogAfterDelete = await request(app).get(`/api/courses?search=${uniqueSuffix}`);
    expect(catalogAfterDelete.status).toBe(200);
    expect((catalogAfterDelete.body.data || []).some((c) => c.id === testCourseId)).toBe(false);

    const detailAfterDelete = await request(app).get(`/api/courses/${testCourseId}`);
    expect(detailAfterDelete.status).toBe(404);

    const enrollAfterDelete = await request(app)
      .get('/api/enrollments/me')
      .set('Cookie', studentCookie);
    expect(enrollAfterDelete.status).toBe(200);
    expect((enrollAfterDelete.body.data || []).some((e) => e.course_id === testCourseId)).toBe(
      false
    );
  });
});
